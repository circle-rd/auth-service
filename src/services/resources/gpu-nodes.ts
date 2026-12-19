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
  type ResourceView,
} from "./registry.js";
import { buildResourceUri, userNamespace } from "./uri.js";

export const GPU_RESOURCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface GpuNodeDeclaration {
  resourceId: string;
  resourceUri: string;
  resourceName: string;
  created: boolean;
}

interface GpuNodeOwner {
  ownerSub: string;
  catalogueId: string;
  resourceName: string;
}

async function shareGpuNode(
  resourceId: string,
  ownerSub: string,
  applicationSlugs: readonly string[],
): Promise<void> {
  for (const applicationSlug of applicationSlugs) {
    try {
      await createResourceGrant({
        resourceId,
        subjectType: "application",
        subjectId: applicationSlug,
        actorUserId: ownerSub,
        permission: "read",
      });
    } catch (err) {
      // The node is committed: failing here would make the relay retry, find
      // the resource and never retry the grant. The owner can still share it.
      logger.warn(
        { err, resourceId, application: applicationSlug },
        "[res] GPU node could not be shared with application",
      );
    }
  }
}

/**
 * Adopt a resource that already holds the node URI. The URI is unique across
 * applications, so a resource owned by someone else, or declared outside the
 * catalogue, is refused instead of being handed back to the caller.
 */
async function adoptGpuNode(
  existing: ResourceView,
  owner: GpuNodeOwner,
): Promise<GpuNodeDeclaration> {
  if (
    existing.applicationId !== owner.catalogueId ||
    existing.ownerType !== "user" ||
    existing.ownerId !== owner.ownerSub
  ) {
    throw ERR.RES_001("The GPU resource URI is already taken");
  }
  if (existing.status === "disabled") {
    throw ERR.RES_001("The GPU resource is disabled");
  }
  if (existing.status === "validated") {
    return {
      resourceId: existing.id,
      resourceUri: existing.uri,
      resourceName: owner.resourceName,
      created: false,
    };
  }
  const autoShare =
    existing.status === "pending_validation"
      ? await listAutoShareApplicationSlugs()
      : [];
  const resource = await markResourceValidated(existing.id);
  await shareGpuNode(resource.id, owner.ownerSub, autoShare);
  return {
    resourceId: resource.id,
    resourceUri: resource.uri,
    resourceName: owner.resourceName,
    created: false,
  };
}

/**
 * Declare a GPU node as a user-owned `gpu://u-<username>/<name>` resource in
 * the catalogue application, mirroring how relay models are declared. The
 * declaration is idempotent; auto-share grants for opted-in applications are
 * made when the node is created or an interrupted creation is completed, so
 * grants the owner revoked are not restored by a re-attach.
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
  const owner: GpuNodeOwner = {
    ownerSub: input.ownerSub,
    catalogueId,
    resourceName,
  };

  const existing = await findResourceByUri(uri);
  if (existing) return adoptGpuNode(existing, owner);

  const autoShare = await listAutoShareApplicationSlugs();
  await ensureCatalogueMember(input.ownerSub);

  let created: ResourceView;
  try {
    created = await createResource({
      applicationId: catalogueId,
      scheme: "gpu",
      locator,
      displayName: resourceName,
      ownerType: "user",
      ownerId: input.ownerSub,
      metadata: { node: true },
    });
  } catch (err) {
    // A concurrent attach won the unique URI between the lookup and the insert.
    if (!(err instanceof ApiError && err.code === "RES_003")) throw err;
    const winner = await findResourceByUri(uri);
    if (!winner) throw err;
    return adoptGpuNode(winner, owner);
  }
  const resource = await markResourceValidated(created.id);
  await shareGpuNode(resource.id, input.ownerSub, autoShare);

  return {
    resourceId: resource.id,
    resourceUri: resource.uri,
    resourceName,
    created: true,
  };
}
