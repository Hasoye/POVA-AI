import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const source = readFileSync(
    "src/lib/server/cost-analytics.ts", "utf8"
);

const match = source.match(/`(with flagged as \([\s\S]*?)`/);
assert.ok(match, "Anomaly query not found");

const fixture = `with fixture(occurred_at, anomaly) as (
    values
      ('2026-01-02'::timestamptz, ARRAY['high_tokens','high_cost','inconsistent_counts']),
      ('2026-01-03'::timestamptz, ARRAY['high_tokens']),
      ('2026-01-04'::timestamptz, ARRAY[]::text[]),
      ('2025-12-31'::timestamptz, ARRAY['high_cost'])
), flagged as`;

const env = { ...process.env };
let connection;

if (process.argv[2]) {
    const db = process.argv[2];
    assert.match(db, /^pova_test_\d+$/);
    connection = ["-d", db];
} else {
    const u = new URL(process.env.DATABASE_URL);

    assert.equal(u.hostname, "localhost");
    assert.equal(u.pathname, "/pova_e2e");

    env.PGPASSWORD = decodeURIComponent(u.password);
    delete env.PGHOSTADDR;
    delete env.PGSERVICE;

    connection = [
        "-h", "localhost",
        "-p", u.port || "5432",
        "-U", decodeURIComponent(u.username),
        "-d", "pova_e2e"
    ];
}

function check(from, to, expected) {
    const query = match[1]
        .replace("with flagged as", fixture)
        .replace("public.ai_usage_events", "fixture")
        .replace('${period.from}', `'${from}'::timestamptz`)
        .replace('${period.to}', `'${to}'::timestamptz`);

    const result = spawnSync("psql", [
        ...connection,
        "-w", "-X", "-q", "-A", "-t",
        "-P", "null=TOTAL",
        "-v", "ON_ERROR_STOP=1",
        "-c", query
    ], { env, encoding: "utf8" });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
        result.stdout.trim().split(/\r?\n/).sort(),
        expected.sort()
    );
}

check("2026-01-01", "2026-02-01", [
    "TOTAL|2",
    "high_tokens|2",
    "high_cost|1",
    "inconsistent_counts|1"
]);

check("2026-01-04", "2026-01-05", ["TOTAL|0"]);
check("2027-01-01", "2027-02-01", ["TOTAL|0"]);

console.log("PASS: Multiple anomaly flags counted correctly");
console.log("PASS: Clean records excluded");
console.log("PASS: Empty reporting periods handled");
console.log("ALL ANOMALY REGRESSION TESTS PASSED");