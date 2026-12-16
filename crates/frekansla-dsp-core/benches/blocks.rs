use frekansla_dsp_core::{process_mono, process_stereo, GainSmoother, Panner};
use std::hint::black_box;
use std::time::Instant;

fn main() {
    for size in [64, 128, 256, 512, 1024] {
        for mono in [false, true] {
            let input = vec![0.25; size];
            let mut frames = vec![[0.25, -0.5]; size];
            let panner = Panner::new(0.35);
            let mut gain = GainSmoother::new(0.7, 48_000.0, 0.02);
            gain.set_target(1.0);
            let mut elapsed = [0.0_f64; 31];
            for (index, time) in elapsed.iter_mut().enumerate() {
                let start = Instant::now();
                for _ in 0..2000 {
                    // Same non-silent input each iteration; reset is included
                    // in the measured stereo workload.
                    if mono {
                        black_box(process_mono(&input, &mut frames, &mut gain, &panner).unwrap());
                    } else {
                        frames.fill([0.25, -0.5]);
                        black_box(process_stereo(&mut frames, &mut gain, &panner));
                    }
                }
                *time = start.elapsed().as_secs_f64() * 1e9 / 2000.0;
                if index == 0 {
                    black_box(&frames);
                }
            }
            elapsed.sort_by(f64::total_cmp);
            println!(
                "mode={} frames={} ns/block min={:.1} median={:.1} p95={:.1}",
                if mono { "mono" } else { "stereo" },
                size,
                elapsed[0],
                elapsed[15],
                elapsed[29]
            );
        }
    }
}
