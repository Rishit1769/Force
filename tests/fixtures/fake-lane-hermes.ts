import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const resumed = args.indexOf("--resume");
const session = resumed < 0 ? "local-" + randomUUID() : args[resumed + 1];
const prompt = readFileSync(0, "utf8");
const home = process.env.HERMES_HOME!;
const db = new DatabaseSync(join(home, "state.db"));
db.exec("PRAGMA busy_timeout=3000");
const model = args[args.indexOf("-m") + 1];
db.prepare(`INSERT INTO sessions (id,cwd,model,billing_provider,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,api_call_count,tool_call_count,model_config) VALUES (?, ?, ?, ?, 35, 5, 4, 10, 2, 1, 3, ?)
  ON CONFLICT(id) DO UPDATE SET input_tokens = input_tokens + 35, cache_read_tokens = cache_read_tokens + 5,
  cache_write_tokens = cache_write_tokens + 4, output_tokens = output_tokens + 10,
  reasoning_tokens = reasoning_tokens + 2, api_call_count = api_call_count + 1, tool_call_count = tool_call_count + 3`)
  .run(session, process.cwd(), model, "opencode-go", JSON.stringify({ _usage_anchor: { prompt_tokens: 22000 } }));
db.close();
appendFileSync(join(home, "logs", "agent.log"), "INFO [" + session + "] API call #1: model=" + model +
  " provider=opencode-go in=44 out=10 cache=5/44 (11%) write=4\n");
if (process.env.FAKE_LANE_PAUSE) {
  appendFileSync(process.env.FAKE_LANE_PAUSE, "ready\n");
  // Hold until the test releases this worker, so contention checks do not race the clock.
  for (const deadline = Date.now() + 60_000; !existsSync(process.env.FAKE_LANE_RELEASE!) && Date.now() < deadline;) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
process.stdout.write(JSON.stringify({ resumed, prompt, effort: args[args.indexOf("--reasoning") + 1],
  tools: args[args.indexOf("-t") + 1], leaked: ["ANTHROPIC_API_KEY", "UNLISTED_SETTING", "FORCE_HOME_DIR"].filter(name => name in process.env) }) + "\nsession_id: " + session + "\n");
process.exitCode = process.env.FAKE_LANE_FAIL ? 12 : 0;
