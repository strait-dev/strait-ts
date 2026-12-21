# A step per branch

Each branch of `step.all`, `step.race` and `step.select` gets its own `step`, and calling the outer `step` while a group is
open throws `strait.invalid_step`. A step key needs a branch identity that does not depend on how promises are scheduled,
and async-local storage cannot give one: `Promise.all` has no group name or branch labels, and `node:async_hooks` is not on
Cloudflare. All four designs we wrote for the workflow interface came to this answer on their own.
