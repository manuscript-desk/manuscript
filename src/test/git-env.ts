// A test run started from a Git hook or `git rebase --exec` inherits GIT_DIR, and every temporary repository the tests
// make would then write into the real repository instead, including `git init --bare` turning its config bare.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX"]) {
  delete process.env[name];
}

// After a commit, Git starts `git maintenance run --auto --detach`, which nothing can await.
// With Git 2.54's default strategy it repacks once two loose objects share the `objects/17` folder, and that repack can
// still be writing into a temporary repository when a test removes it, which fails the removal with ENOTEMPTY.
const count = Number(process.env.GIT_CONFIG_COUNT) || 0;
const keys = Array.from({ length: count }, (_, index) => process.env[`GIT_CONFIG_KEY_${index}`]);
const slot = keys.includes("maintenance.auto") ? keys.lastIndexOf("maintenance.auto") : count;
process.env[`GIT_CONFIG_KEY_${slot}`] = "maintenance.auto";
process.env[`GIT_CONFIG_VALUE_${slot}`] = "false";
process.env.GIT_CONFIG_COUNT = String(Math.max(count, slot + 1));
