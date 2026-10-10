---
type: skill
title: Vehicle motion
description: How a car shot reads as real speed — learned from five paid renders of one Lamborghini shot, 2026-10-10. The Video agent loads this when the brief is a vehicle.
agent: video-agent
inject-when: signals=car,vehicle,lamborghini,drive,driving,highway,freeway,engine,exhaust,downshift,wheels,motorcycle,truck,race
---

# Vehicle motion

A car shot fails in three specific ways, and each one is a sentence in the prompt. These are the
sentences — proven on the same plates across FLUX.3, Seedance 2.5 and Kling 3.0.

## Speed lives in the WORLD, not in the car's position

In a tracking shot the car stays where it is in frame; what changes is the background, the road
and the wheels. Say that outright or the model has two bad options when asked for speed:
slide the car out of frame, or warp the world.

- Write: **"the car stays centered in frame — only the background, the road and the wheels change speed."**
- Never write "pulls ahead of the camera" or "the camera catches up". Kling and FLUX.3 both took
  that literally and sent the car off the right edge.
- Never write "steadily" or "matching speed" in the scene if the shot is supposed to accelerate —
  it is an instruction for constant speed, and it wins.

## Speed language must be BOUNDED

"Flat out", "longest light trails", "maximum speed" produce a light-tunnel at warp. Give the model
a real number and a real duration, and say what it is not:

- Write: **"surges forward like a 50-to-100 mph pull over three seconds; background and road streak
  noticeably faster but stay readable."**
- Add to the scene: **"real car physics at realistic highway speeds — no warp, no hyperspeed, no light tunnel."**
- Physics detail that reads right: a supercar **digs down** on its suspension under power
  (aero pushes it into the road). "Nose lifts" reads as a muscle car and looks wrong on a Lamborghini.

## A backfire is a POP — once the model has a flame, it keeps it

Every model treated "a burst of flame" as permission to run an afterburner for the rest of the
clip. Make it an event with an end, and say "no flame" at every card after it:

- Write: **"a single backfire POP — a short flash of flame from the twin tailpipes, lasting about one
  second only; then the tailpipes are dark for the rest of the shot."**
- Say WHERE: "from the twin tailpipes" — without it the flame comes from under the bumper.
- Negative prompt, when the model takes one: `continuous flame, sustained fire, afterburner, rocket exhaust, jet of fire`.

## Who does what (the honest trade)

- **Kling 3.0** drives: real cruise with poles passing, a surge that builds, continuity held across
  15s, and a drift toward rear three-quarter as the car pulls that reads as a real drone. It treats
  times in a script as suggestions — a pop asked for at 0:04 landed at 0:07 and burned ~2s.
- **FLUX.3 Video** pins: a still at a chosen second lands within half a second, every time. It
  cannot do motion — three renders gave parked, slide-out, and warp. Use it when the frame matters
  more than the drive.
- **Seedance 2.5** moved well but changed night to sunset mid-shot and burned the flame for 5s. Not
  for a continuous night vehicle shot.

Related: [[cinematic-video-paths]] for when the brief wants cuts instead of one hold.
