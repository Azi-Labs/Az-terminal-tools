import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Isolate the real app modules from the webview, keychain and network.
function harness(
  invoke = async () => {
    throw Error("unexpected IPC");
  },
) {
  const data = new Map(),
    events = new Map(),
    errors = [];
  const localStorage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  const window = {
    dispatchEvent: (e) => {
      if (e.type === "azterm:error") errors.push(e.detail);
    },
  };
  const listen = async (k, f) => {
    events.set(k, f);
    return () => events.delete(k);
  };
  const modules = new Map();
  function load(name) {
    if (name.startsWith("@tauri-apps/")) return { invoke, listen };
    if (!modules.has(name)) {
      const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      });
      const exports = {};
      modules.set(name, exports);
      Function("require", "exports", "localStorage", "window", outputText)(load, exports, localStorage, window);
    }
    return modules.get(name);
  }
  return { load, events, errors, data, localStorage };
}
const task = (id, size = 10) => ({
  id,
  name: id,
  kind: "file",
  from: id,
  to: "/dest/" + id,
  dir: "up",
  size,
  mtime: 30,
  status: "wait",
});
test("mixed conflicts never turn resume into implicit overwrite", () => {
  const { resolveConflicts } = harness().load("./transfer");
  const tasks = [task("partial"), task("larger"), task("equal"), task("fresh")];
  const hits = tasks.slice(0, 3).map((t, i) => ({ task: t, existing: { size: [4, 12, 10][i], mtime: 31, isDir: false } }));
  const plan = resolveConflicts(tasks, hits, { partial: "resume", larger: "resume", equal: "resume" });
  assert.deepEqual(
    plan.map((t) => t.id),
    ["partial", "fresh"],
  );
  assert.equal(plan[0].resume, 4);
  assert.equal(plan[0].overwrite, false);
  assert.deepEqual(plan[0].expected, hits[0].existing);
  assert.deepEqual(resolveConflicts(tasks, hits, {}), [tasks[3]]);
  assert.equal(resolveConflicts(tasks, hits, { larger: "overwrite" })[0].overwrite, true);
  assert.equal(resolveConflicts(tasks, hits, { equal: "copy" })[0].to, "/dest/equal (副本)");
});
test("a newer destination needs a decision and empty directories survive planning", async () => {
  const src = [
    { ...task("folder"), path: "/src/folder", kind: "dir" },
    { ...task("file"), path: "/src/file" },
  ];
  const { planSync } = harness(async (cmd) =>
    cmd === "local_list" ? { entries: [] } : [null, { isDir: false, mtime: 33, size: 12 }],
  ).load("./transfer");
  const p = await planSync(src, "/dest", "up", "s");
  assert.deepEqual([p.fresh, p.changed, p.same], [1, 1, 0]);
  assert.deepEqual(
    p.tasks.map((t) => t.kind),
    ["mkdir", "file"],
  );
  assert.ok(!p.tasks[1].overwrite);
});
test("failed or incomplete stat blocks planning", async () => {
  for (const invoke of [
    async () => {
      throw Error("denied");
    },
    async () => [],
  ]) {
    const { findConflicts, planSync } = harness(invoke).load("./transfer");
    await assert.rejects(findConflicts([task("file")], "id"));
    await assert.rejects(planSync([{ ...task("file"), path: "src" }], "dst", "up", "id"));
  }
});
test("no duplicate database import, type-specific ports, reimport stable ids", async () => {
  const { load } = harness();
  const { applyBackup } = load("./backup");
  const json = JSON.stringify({ app: "az-term", dbs: ["postgres", "redis", "mysql"].map((kind) => ({ id: kind, host: "db", kind })) });
  assert.equal((await applyBackup(json)).dbs, 3);
  await applyBackup(json);
  assert.deepEqual(
    load("./store")
      .loadDbs()
      .map((d) => d.port),
    [5432, 6379, 3306],
  );
});
test("quota failure rolls back the whole import and fails note saves", async () => {
  const { load, localStorage, data, errors } = harness();
  const store = load("./store"),
    { applyBackup } = load("./backup");
  const initial = { id: "n", title: "before", body: "draft" };
  store.saveNote(initial);
  const put = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key.includes("dbs")) throw Error("quota");
    put(key, value);
  };
  await assert.rejects(
    applyBackup(JSON.stringify({ app: "az-term", notes: [{ ...initial, title: "after" }], dbs: [{ kind: "mysql", host: "db" }] })),
  );
  assert.deepEqual(store.loadNotes(), [initial]);
  assert.equal(data.size, 1);
  localStorage.setItem = () => {
    throw Error("quota");
  };
  assert.throws(() => store.saveNote({ ...initial, title: "after" }));
  assert.throws(() => store.saveSettings(store.loadSettings()));
  assert.equal(errors.length, 3);
});
test("corrupt storage cannot be overwritten with a one-item list", () => {
  const { data, load } = harness();
  data.set("az-term-notes", "broken");
  assert.throws(() => load("./store").saveNote({ id: "n" }));
  assert.equal(data.get("az-term-notes"), "broken");
});
test("credential slot rotates only for target changes", () => {
  const { saveConnection, saveDb } = harness().load("./store");
  for (const save of [saveConnection, saveDb]) {
    const first = { id: "a", host: "alpha", port: 22, username: "admin", name: "test" };
    save(first);
    const [renamed] = save({ ...first, name: "new name" });
    assert.equal(renamed.credentialKey, undefined);
    const [moved] = save({ ...first, host: "beta" });
    assert.ok(moved.credentialKey);
    const [again] = save({ ...moved, lastUsedAt: 30 });
    assert.equal(moved.credentialKey, again.credentialKey);
  }
});
test("early output and exit events survive until the widget is ready", async () => {
  for (const kind of ["ssh", "pty"]) {
    const { events, load } = harness();
    const { prepare, release, readStream, onEnd } = load("./streams");
    await prepare("session", kind);
    const received = [];
    const data = events.get(kind + "://data/session");
    data({ payload: "banner" });
    data({ payload: "prompt" });
    events.get(kind + (kind === "pty" ? "://exit/session" : "://close/session"))({ payload: kind === "ssh" ? "exit" : 0 });
    readStream("session", (v) => received.push(v));
    onEnd("session", (v) => received.push(v));
    assert.deepEqual(received, ["banner", "prompt", kind === "ssh" ? "exit" : 0]);
    release("session");
    assert.equal(events.size, 0);
  }
});

test("profile tests never borrow credentials from a different target or request a shell", async () => {
  const requests = [];
  const { load } = harness(async (cmd, params) => {
    requests.push([cmd, params]);
    if (cmd === "creds_has") return true;
  });
  const { checkProfile } = load("./profile");
  const old = { id: "saved", protocol: "sftp", host: "alpha", port: 22, username: "operator", authType: "password" };
  await checkProfile({ ...old, host: "beta" }, old);
  const [, request] = requests.find(([cmd]) => cmd === "ssh_connect");
  assert.notEqual(request.params.connId, old.id);
  assert.ok(request.params.testOnly && request.params.sftpOnly);
  assert.equal(request.params.remember, false);
  assert.equal(requests.at(-1)[0], "ssh_close");
  assert.equal(requests.at(-1)[1].sessionId, request.params.sessionId);
  await assert.rejects(checkProfile({ ...old, jumpId: "missing" }, old));
  assert.equal(requests.length, 3);
});
test("failed profile test releases authentication state", async () => {
  const requests = [];
  const { load } = harness(async (cmd) => {
    requests.push(cmd);
    if (cmd === "ssh_connect") throw { auth: true };
  });
  await assert.rejects(load("./profile").checkProfile({ protocol: "ssh", authType: "key", host: "example.invalid" }));
  assert.deepEqual(requests, ["ssh_connect", "ssh_close"]);
});
