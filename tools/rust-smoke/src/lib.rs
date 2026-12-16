#![forbid(unsafe_code)]

// A non-proprietary smoke test for native and WASM toolchains.
// This is not a production DSP implementation.
pub fn identity_sample(sample: f32) -> f32 {
    sample
}

#[cfg(test)]
mod tests {
    use super::identity_sample;

    #[test]
    fn preserves_sample_bits() {
        for sample in [0.0_f32, -0.0, 0.5, -0.5, 1.0, -1.0] {
            assert_eq!(identity_sample(sample).to_bits(), sample.to_bits());
        }
    }
}
