const BENIGN_TFLITE_INFO_PATTERNS = [
  /^\s*INFO:\s+Created TensorFlow Lite XNNPACK delegate/i,
  /^\s*INFO:\s+TensorFlow Lite/i,
];

export function isBenignTfliteInfoLog(args: unknown[]): boolean {
  if (args.length === 0) return false;
  const first = typeof args[0] === 'string' ? args[0] : '';
  return BENIGN_TFLITE_INFO_PATTERNS.some((pattern) => pattern.test(first));
}

/**
 * Emscripten-compiled MediaPipe/TFLite WASM routes C++ stderr (including benign
 * "INFO: Created TensorFlow Lite XNNPACK delegate for CPU." lines) to console.error.
 * This helper reroutes only those known benign INFO messages to console.info while
 * passing all real errors through to the original console.error unchanged.
 */
export async function runWithTfliteLogFilter<T>(fn: () => Promise<T>): Promise<T> {
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (isBenignTfliteInfoLog(args)) {
      console.info(...args);
      return;
    }
    originalError.apply(console, args);
  };
  try {
    return await fn();
  } finally {
    console.error = originalError;
  }
}

export function runSyncWithTfliteLogFilter<T>(fn: () => T): T {
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (isBenignTfliteInfoLog(args)) {
      console.info(...args);
      return;
    }
    originalError.apply(console, args);
  };
  try {
    return fn();
  } finally {
    console.error = originalError;
  }
}
