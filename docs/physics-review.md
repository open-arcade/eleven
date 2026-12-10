# Football physics review

Date: 9 December 2026. Scope: the shared match simulation in `src/shared/sim.js`.
The review covered ball mechanics, passing, shooting, first touch, dribbling,
goalkeeping, set pieces, player movement, tackling, and team AI.

## Method

- Read the full simulation and the input/render boundary.
- Ran isolated flight tests: normal shots, power shots, finesse, chips, lofted
  passes, corners, penalties and one-on-one goalkeeper shots.
- Ran full 11v11 AI matches at 60 Hz, with both halves played, and measured
  score, shots, shots on target, saves, pass completion, bodies near the ball
  and team-mates closer than 3 m.
- Compared the results with the previous build.

## What was wrong

1. **Shots had no vertical aim.** The launch gave the ball a small upward
   speed, then gravity pulled it into the grass. Every normal shot reached the
   goal line at 0.11 m, the radius of the ball. There were no high shots, no
   shots into the corners, and the goalkeeper was never tested in the air.
2. **Lofted passes and crosses used a fixed vertical speed.** A 25 m lofted
   pass landed about 4 m short. A corner kick was aimed 7.5 m past the goal
   line because of a sign error, so it usually went out.
3. **First touch removed too much or too little pace.** A firm pass left the
   receiver's foot at about 40% of the incoming speed, so the ball ran away and
   the receiver had to chase it.
4. **Goalkeeper saves were almost random.** The save roll was 5–17% per
   contact, with no link to placement, height, shot speed or reach. Most
   on-target shots were goals.
5. **AI shot selection was long-range spam.** The AI took shots from up to
   44 m, often through defenders, because that was the only way it reached the
   goal. It rarely used a through ball or a cross into a real target.
6. **Pass completion was not recorded.** `stats.passesOk` stayed at zero, so
   pass accuracy could not be reviewed.
7. **The AI stood still off the ball.** Attackers held a line and did not drift
   or attack the box, so markers could sit on them.

## What changed

### Ball mechanics

- Added a drag-corrected launch solver. It computes the horizontal speed needed
  to reach a target point in a chosen flight time, using the same quadratic drag
  as the flight model.
- Added a vertical solver that computes the launch speed needed to reach a
  target height at the goal line. Shots now arrive between 0.3 m and 2.1 m high.
- Lofted passes and crosses now have a real hang time and land at the target.
- Corners now aim back into the box, not past the goal line.
- Spin still uses a Magnus force; finesse shots now have enough air time for the
  curl to matter.

### Passing

- Ground passes are firmer: 10–22 m/s, scaled by distance and power.
- Lofted passes solve their flight time from distance and lead the receiver by
  that time.
- Through balls target 4.5–9 m of space ahead of the runner, not 15 m.
- First touch now cushions the ball based on control, pressure and speed. A
  clean touch keeps the ball within playing distance; a poor touch lets it run.
- Pass completion is recorded when a team-mate claims the ball. Corners and
  goal kicks count as passes.

### Shooting

- Normal, power, finesse and chip shots each choose a target height and a
  flight time. Power shots stay low, finesse shots rise into the corner, chips
  go over the goalkeeper.
- Headers and volleys use the same solver, so they arc toward the goal instead
  of dropping straight down.
- Accuracy falls with distance and pressure, but height error is smaller than
  side error, so a mis-hit shot usually stays under the bar.

### Goalkeeping

- Save chance now depends on reach, lateral distance, height, shot speed and
  the goalkeeper's rating.
- High shots and shots into the corners are harder to save. A shot straight at
  the keeper is usually saved.
- Penalties reduce the save chance, as they should.
- Keepers can start short from goal kicks and from open-play possession.

### AI

- Shooting is distance-based and lane-aware. The lane check now starts at the
  shooter, aims at the chosen corner and ignores the goalkeeper, so keepers do
  not wrongly block every shot decision. The AI no longer shoots through a wall
  of bodies; it looks for a clear lane or keeps possession.
- Through balls are scored by the space beyond the runner, not only by the
  runner's current position.
- Crosses pick the best-placed team-mate in the box. The striker attacks the
  near post and the far winger attacks the back post.
- Attackers drift across the line and midfielders shift into the half-spaces,
  so markers cannot sit still. Runs are still clamped to the offside line.
- Pressing and tackling are less frantic, so attacks can build instead of
  ending in a tackle every second.

## Measurements

- Shot height at the goal line before: 0.11 m for every normal shot.
  After: 0.29–1.84 m across normal, power, finesse and chip shots.
- Lofted pass over 25 m: about 4.2 m short before; within 1–3 m after.
- Corner target before: 7.5 m beyond the goal line. After: 6.5–9 m inside the
  goal line, in the box.
- One-on-one keeper test, 30 shots from 25 m: 9 goals, 6 saves, 7 wide,
  8 off the woodwork.
- Penalty test with a moving keeper, 20 kicks: 11 goals, 5 saves, 4 off the
  woodwork.
- Four full AI matches after the changes: 1.25 goals per match, 11.5 shots
  per match, 3.75 on target, 2.5 saves, 85% pass completion. An average of 2.14
  players were within 8 m of the ball, and 0.89 team-mate pairs were closer
  than 3 m at each sample.

## Remaining limitations

- The AI still creates few clear chances. In a five-minute match it produces
  roughly 3–9 shots per team, about 6 on average. This is playable, but a top
  football game would create more sustained final-third pressure.
- Player contact is capsule separation plus a strength weight. There is no
  shielding animation or full body duel.
- The spin model uses one vertical axis. It produces curl, but not true dip or
  knuckle.
- Set-piece walls are positional only. There is no jump or wall deflection.
- The goal net is not simulated; the ball stops by the goal-line rule.
- Frame rate, feel and camera framing were not checked on a real device in this
  review. The measurements come from the simulation, not from a browser session.

## Files

- `src/shared/sim.js` — all simulation changes.
- `docs/physics-review.md` — this review.
