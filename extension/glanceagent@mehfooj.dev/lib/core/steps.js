// The movement of an icon, in slow steps. Pure.
//
// Working can last for many minutes, and so can a question nobody answers. Every
// step makes the shell draw a frame, with the whole top bar in it, so there are
// fewer than six steps a second.
//
//   work  the logo tilts to one side and to the other
//   ask   logo and sign get smaller and come back
//
// The logo nearly fills the bar, so nothing here moves up or gets larger.

export const STEP_MS = 170;
export const REST = {angle: 0, scale: 1};

const POSES = {
    work: [0, 6, 12, 6, 0, -6, -12, -6].map(angle => ({angle, scale: 1})),
    ask: [1, 0.9, 0.8, 0.9].map(scale => ({angle: 0, scale})),
};

export const roundOf = motion => POSES[motion].length;

// The pose at the nth step: the angle of the logo in degrees, the scale of the icon.
export const poseAt = (motion, n) => POSES[motion][n % POSES[motion].length];
