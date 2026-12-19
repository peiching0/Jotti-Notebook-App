// Global test setup.
// fast-check property tests run with at least 100 iterations by default.
import * as fc from "fast-check";

fc.configureGlobal({ numRuns: 100 });
