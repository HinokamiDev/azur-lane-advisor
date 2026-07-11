const requested = process.argv[2] ?? "<unknown>";

process.stderr.write(
  `[azur-lane-advisor] command "${requested}" is not implemented in the current phase (data-foundation scaffold).\n` +
    `No data has been created or modified.\n`,
);

process.exit(1);
