import { oneTakePerTask, dropClearedTakes, recoverMissingTaskTakes } from "../lib/audio/active-plan-membership";
const rec = (id: string, task_id: string, sel: boolean, created: string) => ({ id, task_id, is_selected: sel, audio_path: `p/${id}.wav`, created_at: created });
const recs = [rec("a1", "A", false, "1"), rec("a2", "A", false, "2"), rec("b1", "B", true, "1")];
let fails = 0; const ok = (n: string, c: boolean, d = "") => { console.log(`${c ? "PASS" : "FAIL"} ${n} ${d}`); if (!c) fails++; };
// Before the fix: deleted track A (no selected take) still gets its newest take
ok("old behaviour picks deleted take", oneTakePerTask(recs).some((r) => r.task_id === "A"));
const tasks = [{ id: "A", metadata: { takes_cleared: true }, status: "pending", active: true, selected_in_plan: true }, { id: "B", metadata: {}, status: "completed", active: true, selected_in_plan: true }];
const kept = dropClearedTakes(recs, tasks);
const picked = oneTakePerTask(kept);
ok("deleted track has no take", !picked.some((r) => r.task_id === "A"), JSON.stringify(picked.map((r) => r.id)));
ok("other track keeps its take", picked.some((r) => r.id === "b1"));
const recovered = recoverMissingTaskTakes({ planTasks: tasks as any, allRecordings: kept, currentTakes: picked });
ok("recovery does not bring it back", !recovered.some((r) => r.task_id === "A"), JSON.stringify(recovered.map((r) => r.id)));
const afterNewTake = dropClearedTakes([...recs, rec("a3", "A", true, "3")], tasks);
ok("new selected take on that track shows", oneTakePerTask(afterNewTake).some((r) => r.id === "a3"));
if (fails) process.exit(1); console.log("all passed");
