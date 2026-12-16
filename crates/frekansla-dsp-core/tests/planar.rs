use frekansla_dsp_core::{
    process_mono, process_planar_static, process_stereo, GainSmoother, Panner,
};

#[test]
fn planar_matches_metered_frame_kernels() {
    let source = [0.0, 0.25, -0.5, f32::NAN, f32::INFINITY, f32::MIN_POSITIVE];
    for pan in [-1.0, -0.37, 0.0, 0.37, 1.0] {
        let panner = Panner::new(pan);
        for gain in [0.0, 0.5, 1.0, 1.5] {
            let mut left = source;
            let mut right = [0.0; 6];
            let mut expected = [[0.0; 2]; 6];
            process_mono(
                &source,
                &mut expected,
                &mut GainSmoother::new(gain, 44100.0, 0.0),
                &panner,
            )
            .unwrap();
            process_planar_static(&mut left, &mut right, 1, gain, &panner).unwrap();
            for i in 0..source.len() {
                assert_eq!([left[i], right[i]], expected[i]);
            }
            left = source;
            right = [0.5, -0.25, 0.0, 0.1, f32::NAN, -f32::INFINITY];
            for i in 0..source.len() {
                expected[i] = [left[i], right[i]];
            }
            process_stereo(
                &mut expected,
                &mut GainSmoother::new(gain, 44100.0, 0.0),
                &panner,
            );
            process_planar_static(&mut left, &mut right, 2, gain, &panner).unwrap();
            for i in 0..source.len() {
                assert_eq!([left[i], right[i]], expected[i]);
            }
        }
    }
}

#[test]
fn planar_rejects_bad_shape_without_mutation() {
    let mut left = [0.5, 0.25];
    let mut right = [0.25];
    let panner = Panner::new(0.0);
    assert!(process_planar_static(&mut left, &mut right, 2, 1.0, &panner).is_err());
    assert_eq!(left, [0.5, 0.25]);
    assert_eq!(right, [0.25]);
    let mut right = [0.25, 0.5];
    assert!(process_planar_static(&mut left, &mut right, 3, 1.0, &panner).is_err());
    assert_eq!(left, [0.5, 0.25]);
    assert_eq!(right, [0.25, 0.5]);
}
