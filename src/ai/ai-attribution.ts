export type AiAttribution = {
  /** What the call is for, e.g. `note.summarize`. */
  functionId: string
  /** Who the call is for: a user, e.g. `user:42`, or a process, e.g. `cron:digest`. */
  actor: string
}

/** Options to spread into an AI SDK call, so that its telemetry says what and who it is for. */
export const aiAttribution = ({ functionId, actor }: AiAttribution) => ({
  telemetry: { functionId, includeRuntimeContext: { actor: true } },
  runtimeContext: { actor },
})
