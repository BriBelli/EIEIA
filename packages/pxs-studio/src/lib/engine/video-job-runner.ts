/**
 * THE VIDEO JOB WORKER — the thing that outlives the request.
 *
 * A render is minutes; an HTTP request is seconds. Holding one inside the other gave us a hard 600s
 * ceiling (a 2-beat chain barely fit, a 3-beat one could not), lost all visibility the moment a tab
 * closed, and threw away a running chain on a server restart — while the user paid for every second.
 *
 * So the request starts the work and lets go. This runs it, writing everything it learns into the
 * job record as it goes, which is what makes the work watchable from anywhere, survivable across a
 * restart, and RESUMABLE from the beat it reached rather than from the beginning.
 *
 * FIRE-AND-FORGET, DELIBERATELY UNAWAITED. `void startVideoJob(...)` — the caller must not await it,
 * and nothing here may throw into its caller.
 */

import type { Repository } from '../db/repository';
import type { Job } from '../db/models';
import { isCancelRequested, recordJobClip, remainingBeats, updateJob } from '../db/jobs';
import { persistClip, persistReferences } from '../db/persist-clip';
import { runLiveChain } from './chain-runner';
import { MEDIA_MODELS } from './media-registry';
import { mergeVideos, reachableVideoUrl } from './adapters/fal-assemble';
import { readMedia } from '../db/media-store';
import { ingestMedia } from '../db/media-store';
import type { Asset } from '../db/models';

/** Look up the model's label once, so persisted clips carry a human name rather than a slug. */
function labelFor(modelId: string): string {
  return MEDIA_MODELS.find((m) => m.id === modelId)?.label ?? modelId;
}

/**
 * Run a job to completion, or to an honest stop.
 *
 * Never throws: the only caller is a fire-and-forget `void`, so an escaping error would become an
 * unhandled rejection and take the job's final state with it. Every exit writes a status.
 */
export async function runVideoJob(repo: Repository, job: Job): Promise<void> {
  const now = Date.now();
  const modelLabel = labelFor(job.spec.modelId);

  try {
    await updateJob(repo, job.id, { job_status: 'running', progress: { ...job.progress, stage: 'Starting…' } }, now);

    // The user's own pinned frames, persisted once for the whole run.
    const referenceAssetIds = await persistReferences(
      [
        job.spec.startFrame,
        ...(job.spec.references ?? []),
        // Anchors: each shot's own opening and closing stills.
        ...(job.spec.beats ?? []).flatMap((b) => [b.startFrame, b.endFrame, ...(b.keyframes ?? []).map((k) => k.url)]),
      ],
      { repo, userId: job.user_id, threadId: job.thread_id ?? '', interactionId: job.interaction_id ?? '' },
    );

    // RESUME is derived from the clips already produced, not from a stored cursor: the clips are the
    // thing that cost money, so a counter that disagreed with them would either re-render a beat the
    // user has paid for or skip one they have not.
    const beats = remainingBeats(job);
    const alreadyDone = job.clip_asset_ids.length;
    if (beats.length === 0) {
      await updateJob(repo, job.id, { job_status: 'done', progress: { ...job.progress, stage: undefined } });
      return;
    }

    // A resumed chain opens where it left off. Without this it would start from a blank frame and
    // the seam would be visible in the finished sequence.
    let startFrame = job.spec.startFrame;
    let previousClipAssetId: string | undefined = job.clip_asset_ids[job.clip_asset_ids.length - 1];
    if (alreadyDone > 0) {
      const last = (await repo.get('asset', previousClipAssetId!)) as { url?: string } | null;
      if (last?.url) startFrame = last.url;
    }

    let produced = alreadyDone;
    let stopped: string | undefined;

    for await (const ev of runLiveChain({
      beats,
      modelId: job.spec.modelId,
      resolution: job.spec.resolution,
      aspectRatio: job.spec.aspectRatio,
      audio: job.spec.audio,
      startFrame,
      references: job.spec.references,
      referenceNotes: job.spec.referenceNotes,
      // The provider's own progress, written to the job so the tile says "Queued at fal · position
      // 12" instead of a bar that fills up on a guess.
      onStage: (stage) => {
        void updateJob(repo, job.id, {
          progress: { ...job.progress, beatIndex: produced, stage: `Shot ${produced + 1} of ${job.progress.totalBeats} · ${stage}` },
        }).catch(() => {});
      },
      budgetUsd: job.spec.budgetUsd,
      defaultDurationSec: job.spec.defaultDurationSec,
    })) {
      // Cancellation is checked at the BEAT BOUNDARY — the only place stopping is free. A beat
      // already in flight cannot be un-billed, so the promise is "no further beats", not "no
      // further charge", and the message says exactly that.
      if (ev.type === 'beat_start') {
        if (await isCancelRequested(repo, job.id)) {
          await updateJob(repo, job.id, {
            job_status: 'cancelled',
            error: `Cancelled after ${produced} of ${job.progress.totalBeats} beats. Everything rendered so far is saved.`,
            progress: { ...job.progress, beatIndex: produced, stage: undefined },
          });
          return;
        }
        await updateJob(repo, job.id, {
          progress: {
            ...job.progress,
            beatIndex: produced,
            stage: `Rendering shot ${produced + 1} of ${job.progress.totalBeats}…`,
          },
        });
      } else if (ev.type === 'bridging') {
        await updateJob(repo, job.id, {
          progress: { ...job.progress, beatIndex: produced, stage: 'Carrying the last frame forward…' },
        });
      } else if (ev.type === 'clip') {
        // Written down the MOMENT it exists. This is what makes the work survivable.
        const assetId = await persistClip(
          {
            url: ev.clip.url,
            modelId: job.spec.modelId,
            modelLabel,
            index: ev.clip.index + alreadyDone,
            durationSec: ev.clip.durationSec,
            hasAudio: ev.clip.hasAudio,
            openedOn: ev.clip.openedOn,
          },
          {
            repo,
            userId: job.user_id,
            threadId: job.thread_id ?? '',
            interactionId: job.interaction_id ?? '',
            prompt: beats[ev.clip.index]?.prompt ?? job.spec.prompt ?? '',
            referenceAssetIds,
            previousClipAssetId,
            costUsd: ev.clip.costUsd,
          },
        );
        if (assetId) {
          previousClipAssetId = assetId;
          await recordJobClip(repo, job.id, assetId, ev.clip.costUsd);
        }
        produced++;
      } else if (ev.type === 'stopped') {
        stopped = ev.reason;
      }
    }

    const final = (await repo.get('job', job.id)) as Job | null;
    const total = final?.clip_asset_ids.length ?? produced;

    if (stopped) {
      // A stop that produced NOTHING is a failure; one that produced some beats is a partial result
      // the user paid for, and calling that "failed" would misrepresent what they actually have.
      await updateJob(repo, job.id, {
        job_status: total > 0 ? 'done' : 'failed',
        error: stopped,
        progress: { ...job.progress, beatIndex: total, stage: undefined },
      });
      return;
    }

    // A CHAIN IS ONE VIDEO. The clips were the means; the piece is the end. Stitched here, the
    // moment the last clip lands, so the editor hands back one file — Film is for joining
    // separate pieces, not for finishing this one. The parts stay as its lineage.
    if (total >= 2) {
      await updateJob(repo, job.id, { progress: { ...job.progress, beatIndex: total, stage: 'Joining into one video…' } });
      const stitched = await stitchJobClips(repo, job).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'stitch failed' }));
      if (!stitched.ok) {
        await updateJob(repo, job.id, {
          job_status: 'done',
          error: `The clips rendered but could not be joined — ${stitched.reason}. Join them in Film.`,
          progress: { ...job.progress, beatIndex: total, stage: undefined },
        });
        return;
      }
    }

    await updateJob(repo, job.id, {
      job_status: 'done',
      progress: { ...job.progress, beatIndex: total, stage: undefined },
    });
  } catch (err) {
    await updateJob(repo, job.id, {
      job_status: 'failed',
      error: err instanceof Error ? err.message : 'The render failed unexpectedly.',
    }).catch(() => {
      /* the job record is the last thing we can write; if that fails there is nowhere left to say so */
    });
  }
}

/**
 * Start a job without waiting for it. The caller returns to the user immediately.
 *
 * `void startVideoJob(...)` is the intended call — awaiting it reintroduces the exact coupling this
 * whole file exists to remove.
 */
export function startVideoJob(repo: Repository, job: Job): void {
  void runVideoJob(repo, job).catch((err) => {
    console.warn('[video-job] runner escaped:', err);
  });
}


/** Join a finished chain's clips, in order, into one asset. Never throws past its caller. */
async function stitchJobClips(repo: Repository, job: Job): Promise<{ ok: true; assetId: string } | { ok: false; reason: string }> {
  const key = process.env.FAL_API_KEY;
  if (!key) return { ok: false, reason: 'no fal key for joining' };
  const fresh = (await repo.get('job', job.id)) as Job | null;
  const ids = fresh?.clip_asset_ids ?? [];
  const clips: Asset[] = [];
  for (const id of ids) {
    const a = (await repo.get('asset', id)) as Asset | null;
    if (a?.kind === 'video') clips.push(a);
  }
  if (clips.length < 2) return { ok: false, reason: 'fewer than two clips' };
  const urls: string[] = [];
  for (const c of clips) {
    let bytes: Uint8Array | undefined;
    if (c.url.startsWith('/api/media/')) {
      const stored = await readMedia(c.url.slice('/api/media/'.length));
      if (!stored) return { ok: false, reason: `clip ${c.id} file missing` };
      bytes = new Uint8Array(stored.bytes);
    }
    const u = await reachableVideoUrl({ url: c.url, bytes, fileName: `${c.id}.mp4` }, key);
    if (!u) return { ok: false, reason: `could not upload clip ${c.id}` };
    urls.push(u);
  }
  const { scene, reason } = await mergeVideos(urls);
  if (!scene) return { ok: false, reason: reason ?? 'merge failed' };
  const stored = await ingestMedia(scene.url);
  const now = Date.now();
  const asset: Asset = {
    id: `asset-${now}-${Math.random().toString(36).slice(2)}`,
    user_id: job.user_id,
    category: 'asset',
    status: 'active',
    created_at: now,
    updated_at: now,
    kind: 'video',
    source: 'generated',
    // The piece is what was set out to make — saved first-class; its clips stay ephemeral lineage.
    retention: 'saved',
    thread_id: job.thread_id ?? clips[0]!.thread_id,
    interaction_id: job.interaction_id ?? clips[0]!.interaction_id,
    url: stored.url,
    model_label: `${labelFor(job.spec.modelId)} · ${clips.length} clips joined`,
    duration_sec: scene.durationSec ? Math.round(scene.durationSec) : clips.reduce((t, c) => t + (c.duration_sec ?? 0), 0),
    has_audio: clips.some((c) => c.has_audio),
    reference_asset_ids: clips.map((c) => c.id),
    prompt: clips.map((c) => c.prompt).filter(Boolean).join(' → ') || undefined,
  };
  await repo.put(asset);
  // Not a produced shot — recorded on the job as its RESULT, so resume math (clips = shots done) holds.
  await updateJob(repo, job.id, { result_asset_id: asset.id } as Partial<Job>);
  return { ok: true, assetId: asset.id };
}
