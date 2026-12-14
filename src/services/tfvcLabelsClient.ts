// Implements the TfvcLabelsClient contract — see contracts/tfvc-labels-client.md and research.md §3.
import { TfvcRestClient } from 'azure-devops-extension-api/Tfvc/TfvcClient';
import type { TfvcItem, TfvcLabelRequestData } from 'azure-devops-extension-api/Tfvc';
import * as SDK from 'azure-devops-extension-sdk';
import { getClient } from 'azure-devops-extension-api/Common/Client';
import type { DataAccessError, LabelItem, TfvcLabel } from '../models/types';
import { leafSegment, parentPath } from '../common/formatting';

export interface TfvcLabelsClient {
  getLabels(): Promise<TfvcLabel[]>;
  getLabel(labelId: string): Promise<TfvcLabel>;
  getLabelFolderContents(labelId: string, folderPath: string): Promise<LabelItem[]>;
}

interface TfvcLabelRefLike {
  id?: number | string;
  name?: string;
  description?: string;
  owner?: { id?: string; displayName?: string; imageUrl?: string };
  modifiedDate?: Date | string;
}

function toDataAccessError(error: unknown): DataAccessError {
  const status = (error as { status?: number } | undefined)?.status;
  if (status === 401 || status === 403) {
    return { kind: 'unauthorized', message: 'You do not have permission to access this data.' };
  }
  if (status === 404) {
    return { kind: 'not-found', message: 'The requested label could not be found.' };
  }
  if (error instanceof TypeError) {
    return { kind: 'network', message: 'A network error occurred while loading data.' };
  }
  return {
    kind: 'unknown',
    message: error instanceof Error ? error.message : 'An unknown error occurred.',
  };
}

function mapLabel(ref: TfvcLabelRefLike, scopePath: string): TfvcLabel {
  return {
    id: String(ref.id ?? ''),
    name: ref.name ?? '',
    description: ref.description && ref.description.length > 0 ? ref.description : null,
    createdDate: ref.modifiedDate ? new Date(ref.modifiedDate).toISOString() : '',
    creator: {
      id: ref.owner?.id ?? '',
      displayName: ref.owner?.displayName ?? 'Unknown',
      avatarUrl: ref.owner?.imageUrl ?? null,
    },
    scopePath,
  };
}

// Folders before files, alphabetically within each group (matches Azure DevOps' version control explorer ordering).
function compareItems(a: LabelItem, b: LabelItem): number {
  if (a.type !== b.type) {
    return a.type === 'folder' ? -1 : 1;
  }
  return a.name.localeCompare(b.name);
}

function mapItem(item: TfvcItem): LabelItem {
  const path = item.path ?? '';
  return {
    path,
    name: leafSegment(path),
    type: item.isFolder ? 'folder' : 'file',
    changeset: item.version ?? 0,
    checkedInDate: item.changeDate ? new Date(item.changeDate).toISOString() : '',
  };
}

// Some older TFVC labels only recorded the specific files/folders that were explicitly labeled,
// without entries for their containing directories. getLabelFolderContents finds a node's direct
// children by exact parent-path match, so a missing intermediate folder breaks that chain: the
// folder tree can't connect the scope root down to the deeply nested item and collapses back to
// showing just the server root ("$") instead of the real hierarchy. Synthesizing the missing
// ancestor folders restores a complete, walkable hierarchy for every item regardless of how the
// label originally recorded it.
function withSynthesizedAncestors(items: LabelItem[]): LabelItem[] {
  const byPath = new Map<string, LabelItem>(items.map((item) => [item.path, item]));
  for (const item of items) {
    let ancestorPath = parentPath(item.path);
    // Guard against pathological/cyclical path data in very old labels; parentPath always
    // strictly shortens its input, so this should never actually be reached.
    let guard = 0;
    while (ancestorPath && !byPath.has(ancestorPath) && guard < 1000) {
      byPath.set(ancestorPath, {
        path: ancestorPath,
        name: leafSegment(ancestorPath),
        type: 'folder',
        changeset: item.changeset,
        checkedInDate: item.checkedInDate,
      });
      ancestorPath = parentPath(ancestorPath);
      guard += 1;
    }
  }
  return Array.from(byPath.values());
}

export class RestTfvcLabelsClient implements TfvcLabelsClient {
  private readonly client = getClient(TfvcRestClient);
  private readonly itemsCache = new Map<string, LabelItem[]>();

  private getScopePath(): string {
    const project = SDK.getWebContext().project?.name ?? '';
    return `$/${project}`;
  }

  private getRequestData(): TfvcLabelRequestData {
    const project = SDK.getWebContext().project?.name ?? '';
    return {
      labelScope: project,
      name: '*',
      owner: '',
      itemLabelFilter: '',
      maxItemCount: 0,
      includeLinks: false,
    };
  }

  async getLabels(): Promise<TfvcLabel[]> {
    try {
      const project = SDK.getWebContext().project?.name;
      const labels = await this.client.getLabels(this.getRequestData(), project);
      const scopePath = this.getScopePath();
      return (labels ?? []).map((label) => mapLabel(label, scopePath));
    } catch (error) {
      throw toDataAccessError(error);
    }
  }

  async getLabel(labelId: string): Promise<TfvcLabel> {
    try {
      const project = SDK.getWebContext().project?.name;
      const label = await this.client.getLabel(labelId, this.getRequestData(), project);
      if (!label) {
        throw { status: 404 };
      }
      return mapLabel(label, this.getScopePath());
    } catch (error) {
      throw toDataAccessError(error);
    }
  }

  async getLabelFolderContents(labelId: string, folderPath: string): Promise<LabelItem[]> {
    try {
      const allItems = await this.getAllItems(labelId);
      return allItems.filter((item) => parentPath(item.path) === folderPath).sort(compareItems);
    } catch (error) {
      throw toDataAccessError(error);
    }
  }

  private async getAllItems(labelId: string): Promise<LabelItem[]> {
    const cached = this.itemsCache.get(labelId);
    if (cached) {
      return cached;
    }
    const items = await this.client.getLabelItems(labelId);
    const mapped = withSynthesizedAncestors((items ?? []).map(mapItem));
    this.itemsCache.set(labelId, mapped);
    return mapped;
  }
}

export const tfvcLabelsClient: TfvcLabelsClient = new RestTfvcLabelsClient();
