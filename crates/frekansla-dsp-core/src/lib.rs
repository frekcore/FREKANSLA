#![forbid(unsafe_code)]

//! Isolated DSP primitives; no runtime integration or allocation.
use std::f64::consts::FRAC_PI_2;

fn sample(value: f32) -> f32 {
    if value.is_finite() && !value.is_subnormal() {
        value
    } else {
        0.0
    }
}

fn gain_value(value: f32) -> f64 {
    f64::from(sample(value).max(0.0))
}

fn pan_value(value: f32) -> f64 {
    f64::from(sample(value).clamp(-1.0, 1.0))
}

/// Nonfinite and subnormal samples are replaced by zero.
/// No clipping is performed; an overflowing result is replaced by zero.
pub fn apply_gain(value: f32, gain: f32) -> f32 {
    sample((f64::from(sample(value)) * gain_value(gain)) as f32)
}

/// One-pole target smoothing. The first frame uses the initial value.
/// Zero/invalid time or sample rate selects immediate changes.
#[derive(Clone, Copy, Debug)]
pub struct GainSmoother {
    current: f64,
    target: f64,
    retention: f64,
}

impl GainSmoother {
    pub fn new(initial: f32, sample_rate: f64, seconds: f64) -> Self {
        let duration = sample_rate * seconds;
        let retention = if sample_rate.is_finite()
            && seconds.is_finite()
            && sample_rate > 0.0
            && seconds > 0.0
            && duration.is_finite()
            && duration > 0.0
        {
            (-1.0 / duration).exp()
        } else {
            0.0
        };
        let current = gain_value(initial);
        Self {
            current,
            target: current,
            retention,
        }
    }

    pub fn set_target(&mut self, target: f32) {
        self.target = gain_value(target);
        if self.retention == 0.0 {
            self.current = self.target;
        }
    }

    pub fn current(&self) -> f32 {
        sample(self.current as f32)
    }

    pub fn next_gain(&mut self) -> f32 {
        let value = self.current();
        self.current = self.target + (self.current - self.target) * self.retention;
        value
    }
}

fn coefficients(position: f64) -> (f64, f64) {
    if position <= 0.0 {
        (1.0, 0.0)
    } else if position >= 1.0 {
        (0.0, 1.0)
    } else {
        let angle = position * FRAC_PI_2;
        (angle.cos(), angle.sin())
    }
}

/// Equal-power mono to stereo, and stereo crossfeed following Web Audio's
/// channel-dependent pan law. Coefficients are prepared outside processing.
#[derive(Clone, Copy, Debug)]
pub struct Panner {
    pan: f64,
    left: f64,
    right: f64,
    mono_left: f64,
    mono_right: f64,
}

impl Panner {
    pub fn new(pan: f32) -> Self {
        let pan = pan_value(pan);
        let (left, right) = coefficients(if pan <= 0.0 { pan + 1.0 } else { pan });
        let (mono_left, mono_right) = coefficients((pan + 1.0) * 0.5);
        Self {
            pan,
            left,
            right,
            mono_left,
            mono_right,
        }
    }

    pub fn mono(&self, input: f32) -> [f32; 2] {
        let input = f64::from(sample(input));
        [
            sample((input * self.mono_left) as f32),
            sample((input * self.mono_right) as f32),
        ]
    }

    pub fn stereo(&self, frame: [f32; 2]) -> [f32; 2] {
        let left = f64::from(sample(frame[0]));
        let right = f64::from(sample(frame[1]));
        if self.pan <= 0.0 {
            [
                sample((left + right * self.left) as f32),
                sample((right * self.right) as f32),
            ]
        } else {
            [
                sample((left * self.left) as f32),
                sample((right + left * self.right) as f32),
            ]
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Levels {
    pub peak: f32,
    pub rms: f32,
}

#[derive(Default)]
struct Meter {
    peak: f32,
    sum: f64,
    count: usize,
}

impl Meter {
    fn push(&mut self, value: f32) {
        let value = sample(value);
        self.peak = self.peak.max(value.abs());
        let x = f64::from(value);
        self.sum += x * x;
        self.count += 1;
    }

    fn finish(self) -> Levels {
        Levels {
            peak: self.peak,
            rms: if self.count == 0 {
                0.0
            } else {
                sample((self.sum / self.count as f64).sqrt() as f32)
            },
        }
    }
}

pub fn levels(samples: &[f32]) -> Levels {
    let mut meter = Meter::default();
    for &value in samples {
        meter.push(value);
    }
    meter.finish()
}

#[inline]
fn mono_frame(value: f32, gain: f32, panner: &Panner) -> [f32; 2] {
    panner.mono(apply_gain(value, gain))
}

#[inline]
fn stereo_frame(frame: [f32; 2], gain: f32, panner: &Panner) -> [f32; 2] {
    panner.stereo([apply_gain(frame[0], gain), apply_gain(frame[1], gain)])
}

/// Offline constant controls: planar in-place, no meters or per-frame smoothing.
/// The existing frame kernels remain the only implementation of gain and pan.
/// Left is the mono input when channels is 1; both channels are output.
pub fn process_planar_static(
    left: &mut [f32],
    right: &mut [f32],
    channels: usize,
    gain: f32,
    panner: &Panner,
) -> Result<(), LengthMismatch> {
    if left.len() != right.len() || !(channels == 1 || channels == 2) {
        return Err(LengthMismatch);
    }
    if channels == 1 {
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            [*l, *r] = mono_frame(*l, gain, panner);
        }
    } else {
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            [*l, *r] = stereo_frame([*l, *r], gain, panner);
        }
    }
    Ok(())
}

/// Interleaved stereo frames; in-place, gain before pan, combined-channel
/// peak/RMS on the output. State is retained across arbitrary block sizes.
pub fn process_stereo(frames: &mut [[f32; 2]], gain: &mut GainSmoother, panner: &Panner) -> Levels {
    let mut meter = Meter::default();
    for frame in frames {
        let g = gain.next_gain();
        *frame = stereo_frame(*frame, g, panner);
        meter.push(frame[0]);
        meter.push(frame[1]);
    }
    meter.finish()
}

/// Mono to stereo into caller-owned storage. Mismatched lengths are rejected
/// before modifying output or smoothing state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LengthMismatch;

pub fn process_mono(
    input: &[f32],
    output: &mut [[f32; 2]],
    gain: &mut GainSmoother,
    panner: &Panner,
) -> Result<Levels, LengthMismatch> {
    if input.len() != output.len() {
        return Err(LengthMismatch);
    }
    let mut meter = Meter::default();
    for (&value, frame) in input.iter().zip(output.iter_mut()) {
        *frame = mono_frame(value, gain.next_gain(), panner);
        meter.push(frame[0]);
        meter.push(frame[1]);
    }
    Ok(meter.finish())
}
