use frekansla_dsp_core::{process_mono, process_stereo, GainSmoother, Panner};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

thread_local! {
    static COUNT: Cell<Option<usize>> = const { Cell::new(None) };
}

struct Counting;

fn record() {
    let _ = COUNT.try_with(|count| {
        if let Some(n) = count.get() {
            count.set(Some(n + 1));
        }
    });
}

// Test-only instrumentation; production library forbids unsafe code.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        record();
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        record();
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        record();
        unsafe { System.realloc(ptr, layout, size) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOC: Counting = Counting;

#[test]
fn processing_does_not_allocate() {
    let mut frames = [[0.25, -0.5]; 512];
    let mono = [0.5; 512];
    let mut gain = GainSmoother::new(0.0, 48_000.0, 0.02);
    gain.set_target(1.0);
    let pan = Panner::new(0.2);
    COUNT.with(|count| count.set(Some(0)));
    for _ in 0..100 {
        std::hint::black_box(process_stereo(&mut frames, &mut gain, &pan));
        let result = process_mono(&mono, &mut frames, &mut gain, &pan);
        std::hint::black_box(result.unwrap());
    }
    let total = COUNT.with(|count| count.replace(None).unwrap());
    assert_eq!(total, 0, "processing allocated {total} times");
}
