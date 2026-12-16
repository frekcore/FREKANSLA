// ABI boundary only: all signal processing stays in the library.
#[cfg(target_arch = "wasm32")]
mod bridge {
    use frekansla_dsp_core::{
        process_mono, process_planar_static, process_stereo, GainSmoother, Levels, Panner,
    };
    use std::cell::RefCell;

    const CAP: usize = 512;

    struct Bridge {
        mono: [f32; CAP],
        stereo: [[f32; 2]; CAP],
        planar_right: [f32; CAP],
        gain: GainSmoother,
        panner: Panner,
        levels: Levels,
    }

    thread_local! {
        static STATE: RefCell<Bridge> = RefCell::new(Bridge {
            mono: [0.0; CAP],
            stereo: [[0.0; 2]; CAP],
            planar_right: [0.0; CAP],
            gain: GainSmoother::new(1.0, 48000.0, 0.0),
            panner: Panner::new(0.0),
            levels: Levels::default(),
        });
    }

    #[no_mangle]
    pub extern "C" fn dsp_abi_version() -> u32 {
        1
    }

    #[no_mangle]
    pub extern "C" fn dsp_capacity() -> usize {
        CAP
    }

    #[no_mangle]
    pub extern "C" fn dsp_configure(gain: f32, pan: f32, rate: f64, seconds: f64) {
        STATE.with(|state| {
            let mut s = state.borrow_mut();
            s.gain = GainSmoother::new(gain, rate, seconds);
            s.panner = Panner::new(pan);
        });
    }

    #[no_mangle]
    pub extern "C" fn dsp_target_gain(gain: f32) {
        STATE.with(|state| state.borrow_mut().gain.set_target(gain));
    }

    #[no_mangle]
    pub extern "C" fn dsp_mono_ptr() -> *mut f32 {
        STATE.with(|state| state.borrow_mut().mono.as_mut_ptr())
    }

    #[no_mangle]
    pub extern "C" fn dsp_stereo_ptr() -> *mut f32 {
        STATE.with(|state| state.borrow_mut().stereo.as_mut_ptr().cast())
    }

    #[no_mangle]
    pub extern "C" fn dsp_process(channels: usize, frames: usize) -> u32 {
        if frames > CAP || !(channels == 1 || channels == 2) {
            return 0;
        }
        STATE.with(|state| {
            let mut state = state.borrow_mut();
            let Bridge {
                mono,
                stereo,
                gain,
                panner,
                levels,
                ..
            } = &mut *state;
            *levels = if channels == 1 {
                match process_mono(&mono[..frames], &mut stereo[..frames], gain, panner) {
                    Ok(value) => value,
                    Err(_) => return 0,
                }
            } else {
                process_stereo(&mut stereo[..frames], gain, panner)
            };
            1
        })
    }

    // Optional ABI-1 extension for offline static gain/pan only.
    #[no_mangle]
    pub extern "C" fn dsp_planar_right_ptr() -> *mut f32 {
        STATE.with(|state| state.borrow_mut().planar_right.as_mut_ptr())
    }

    #[no_mangle]
    pub extern "C" fn dsp_process_planar_static(channels: usize, frames: usize) -> u32 {
        if frames > CAP || !(channels == 1 || channels == 2) {
            return 0;
        }
        STATE.with(|state| {
            let mut s = state.borrow_mut();
            let Bridge {
                mono,
                planar_right,
                gain,
                panner,
                levels,
                ..
            } = &mut *s;
            *levels = Levels::default();
            u32::from(
                process_planar_static(
                    &mut mono[..frames],
                    &mut planar_right[..frames],
                    channels,
                    gain.current(),
                    panner,
                )
                .is_ok(),
            )
        })
    }

    #[no_mangle]
    pub extern "C" fn dsp_peak() -> f32 {
        STATE.with(|state| state.borrow().levels.peak)
    }

    #[no_mangle]
    pub extern "C" fn dsp_rms() -> f32 {
        STATE.with(|state| state.borrow().levels.rms)
    }
}

fn main() {}
