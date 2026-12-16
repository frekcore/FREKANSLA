use frekansla_dsp_core::{levels, process_mono, process_stereo, GainSmoother, Levels, Panner};

fn close(actual: f32, expected: f32) {
    let tolerance = 2e-6 * expected.abs().max(1.0);
    assert!(actual.is_finite());
    assert!(
        (actual - expected).abs() <= tolerance,
        "{actual} != {expected}"
    );
}

#[test]
fn js_reference_vectors() {
    let mut name = "";
    let mut smoother = GainSmoother::new(1.0, 48_000.0, 0.0);
    for line in include_str!("../fixtures/vectors.tsv").lines().skip(1) {
        let c: Vec<_> = line.split('\t').collect();
        assert_eq!(c.len(), 13);
        let x = |i: usize| c[i].parse::<f32>().unwrap();
        if name != c[0] {
            name = c[0];
            smoother = GainSmoother::new(
                x(2),
                c[4].parse::<f64>().unwrap(),
                c[5].parse::<f64>().unwrap(),
            );
            smoother.set_target(x(3));
        }
        let panner = Panner::new(x(6));
        let mut frame = [[x(7), x(8)]];
        let meter = if c[1] == "m" {
            process_mono(&[x(7)], &mut frame, &mut smoother, &panner).unwrap()
        } else {
            process_stereo(&mut frame, &mut smoother, &panner)
        };
        close(frame[0][0], x(9));
        close(frame[0][1], x(10));
        close(meter.peak, x(11));
        close(meter.rms, x(12));
    }
}

#[test]
fn partition_invariance_and_empty_blocks() {
    let mut whole = [[0.25, -0.5]; 257];
    let mut split = whole;
    let mut a = GainSmoother::new(0.0, 48_000.0, 0.02);
    a.set_target(1.0);
    let mut b = a;
    let p = Panner::new(0.4);
    let combined = process_stereo(&mut whole, &mut a, &p);
    assert_eq!(process_stereo(&mut [], &mut b, &p), Levels::default());
    for block in split.chunks_mut(31) {
        process_stereo(block, &mut b, &p);
    }
    assert_eq!(whole, split);
    assert_eq!(a.current().to_bits(), b.current().to_bits());
    let flattened: Vec<_> = whole.into_iter().flatten().collect();
    assert_eq!(combined, levels(&flattened));
}

#[test]
fn finite_meter_and_length_error() {
    let values = [f32::NAN, f32::INFINITY, -1.0, 1.0];
    assert_eq!(levels(&values).peak, 1.0);
    close(levels(&values).rms, 0.5_f32.sqrt());
    assert_eq!(levels(&[]), Levels::default());
    let mut state = GainSmoother::new(0.0, 48_000.0, 0.02);
    state.set_target(1.0);
    let mut output = [[0.25, 0.5]];
    assert!(process_mono(&[], &mut output, &mut state, &Panner::new(0.0)).is_err());
    assert_eq!(output, [[0.25, 0.5]]);
    assert_eq!(state.current(), 0.0);
}
