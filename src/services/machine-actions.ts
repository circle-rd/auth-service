import { machineActionEvents } from "../db/schema.js";
import type { DbExecutor } from "./credential-user.js";

export interface MachineActionInput {
  /** The calling machine client: the application slug and id. */
  clientId: string;
  applicationId: string;
  action:
    | "role.grant"
    | "role.revoke"
    | "limit.set"
    | "application.state"
    | "mcp-key.issue"
    | "mcp-key.revoke";
  subjectType: "user" | "application";
  subjectId: string;
  detail: Record<string, unknown>;
  reason: string;
}

/** Appends one audit row; callers run it inside the transaction it audits. */
export async function recordMachineAction(
  exec: DbExecutor,
  input: MachineActionInput,
): Promise<void> {
  await exec.insert(machineActionEvents).values(input);
}
