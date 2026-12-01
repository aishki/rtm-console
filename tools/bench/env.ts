// Settings for the benchmarks: no database and no real config, as the unit tests run (vitest.config.mts).
// Imported first, because some modules read the settings when they load.
process.env.APP_ENV ??= "test";
process.env.PERSISTENCE_MODE ??= "memory";
