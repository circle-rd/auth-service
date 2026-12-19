import { config } from "../../config.js";
import { listAutoShareApplicationSlugs as listOptedInApplications } from "./identity-facts.js";

/** Applications that take every newly declared relay resource, read-only. */
export async function listAutoShareApplicationSlugs(): Promise<string[]> {
  if (!config.features.resourceSharing) return [];
  return listOptedInApplications();
}
