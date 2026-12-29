import { BitbucketSync } from './bitbucket/sync.js';
import { JiraSync } from './jira/sync.js';
import type { TaskRouterDeps } from './router.js';
import type { TaskStore } from './store.js';
import { TaskSync } from './sync.js';

/** Everything the Task router needs, built the same way in single-user and multi-user mode. */
export function taskDeps(store: TaskStore): TaskRouterDeps {
  const jira = new JiraSync(store);
  const bitbucket = new BitbucketSync(store);
  return { jira, bitbucket, sync: new TaskSync(store, jira, bitbucket) };
}
