# A job has no waits

Strait can hold the run of a job until an event arrives or a child run ends, and 0.7 had `ctx.waitForEvent` and a waiting
`ctx.spawn` for it. We took both out in 0.8. They did not wait: the call returned, the run was held, and later the job
started again from the top, while `step.waitForEvent` of a workflow gives the event and goes on. One name had two
behaviors, and a timeout ended the job's run where a step gives `null`.

Waiting is what a workflow is for, so that is the one way in every SDK. Do not add a wait to the context of a job because
the server has a route for it.
