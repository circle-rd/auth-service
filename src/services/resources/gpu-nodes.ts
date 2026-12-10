import { ApiError, ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import { listAutoShareApplicationSlugs } from "./auto-share.js";
import {
  ensureCatalogueMember,
  findCatalogueApplicationId,
} from "./catalogue-app.js";
import { getUsername } from "./identity-facts.js";
import { createResourceGrant } from "./grants.js";
import {
  createResource,
  findResourceByUri,
  markResourceValidated,
} from "./registry.js";
import { buildResourceUri, userNamespace } from "./uri.js";

export const GPU_RESOURCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface GpuNodeDeclaration {
  resourceId: string;
  resourceUri: string;
  resourceName: string;
  created: boolean;
}

/**
 * Declare a GPU node as a user-owned `gpu://u-<username>/<name>` resource in
 * the catalogue application, mirroring how relay models are declared. The
 * declaration is idempotent; an existing resource is returned as-is and the
 * auto-share grants are (re)made for opted-in applications only on creation.
 */
export async function declareGpuNode(input: {
  ownerSub: string;
  resourceName: string;
}): Promise<GpuNodeDeclaration> {
  const resourceName = input.resourceName.trim().toLowerCase();
  if (!GPU_RESOURCE_NAME_RE.test(resourceName)) {
    throw ERR.RES_001("A GPU node name must match ^[a-z0-9][a-z0-9-]{0,62}$");
  }
  const username = await getUsername(input.ownerSub);
  if (!username) throw ERR.RES_017();
  const locator = `${userNamespace(username)}/${resourceName}`;
  const uri = buildResourceUri("gpu", locator);

  const catalogueId = await findCatalogueApplicationId();
  if (!catalogueId) throw ERR.RES_004();

  const existing = await findResourceByUri(uri);
  if (existing) {
    if (existing.ownerType !== "user" || existing.ownerId !== input.ownerSub) {
      throw ERR.RES_001("The GPU resource URI is already taken");
    }
    if (existing.status === "disabled") {
      throw ERR.RES_001("The GPU resource is disabled");
    }
    const resource =
      existing.status === "validated"
        ? existing
        : await markResourceValidated(existing.id);
    return {
      resourceId: resource.id,
      resourceUri: resource.uri,
      resourceName,
      created: false,
    };
  }

  await ensureCatalogueMember(input.ownerSub);

  const created = await createResource({
    applicationId: catalogueId,
    scheme: "gpu",
    locator,
    displayName: resourceName,
    ownerType: "user",
    ownerId: input.ownerSub,
    metadata: { node: true },
  });
  const resource = await markResourceValidated(created.id);

  const autoShare = await listAutoShareApplicationSlugs();
  for (const applicationSlug of autoShare) {
    try {
      await createResourceGrant({
        resourceId: resource.id,
        subjectType: "application",
        subjectId: applicationSlug,
        actorUserId: input.ownerSub,
        permission: "read",
      });
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "RES_001" || err.code === "RES_008")
      ) {
        logger.warn(
          { err, resourceId: resource.id, application: applicationSlug },
          "[res] GPU node could not be shared with application",
        );
        continue;
      }
      throw err;
    }
  }

  return {
    resourceId: resource.id,
    resourceUri: resource.uri,
    resourceName,
    created: true,
  };
}
