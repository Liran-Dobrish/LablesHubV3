// Contract test for TfvcLabelsClient — see contracts/tfvc-labels-client.md.
import { getClient } from 'azure-devops-extension-api/Common/Client';

jest.mock('azure-devops-extension-api/Common/Client', () => ({
  getClient: jest.fn(),
}));

jest.mock('azure-devops-extension-api/Tfvc/TfvcClient', () => ({
  TfvcRestClient: class MockTfvcRestClient {},
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RestTfvcLabelsClient } = require('../../src/services/tfvcLabelsClient');

describe('RestTfvcLabelsClient', () => {
  const mockGetLabels = jest.fn();
  const mockGetLabel = jest.fn();
  const mockGetLabelItems = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (getClient as jest.Mock).mockReturnValue({
      getLabels: mockGetLabels,
      getLabel: mockGetLabel,
      getLabelItems: mockGetLabelItems,
    });
  });

  it('getLabels maps TfvcLabelRef[] to TfvcLabel[]', async () => {
    mockGetLabels.mockResolvedValue([
      {
        id: 'label-1',
        name: 'Release-1.0',
        description: 'First release',
        owner: { id: 'user-1', displayName: 'Alice', imageUrl: 'https://example/avatar.png' },
        modifiedDate: '2026-01-01T00:00:00Z',
      },
    ]);

    const client = new RestTfvcLabelsClient();
    const labels = await client.getLabels();

    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({
      id: 'label-1',
      name: 'Release-1.0',
      description: 'First release',
      creator: { id: 'user-1', displayName: 'Alice' },
    });
  });

  it('getLabel maps a single label and throws not-found DataAccessError when absent', async () => {
    mockGetLabel.mockResolvedValueOnce(null);
    const client = new RestTfvcLabelsClient();

    await expect(client.getLabel('missing-id')).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('getLabelFolderContents returns only direct children of the given folder path', async () => {
    mockGetLabelItems.mockResolvedValue([
      { path: '$/Proj/Folder', isFolder: true },
      { path: '$/Proj/Folder/File1.txt', isFolder: false },
      { path: '$/Proj/Folder/Sub', isFolder: true },
      { path: '$/Proj/Folder/Sub/Deep.txt', isFolder: false },
    ]);

    const client = new RestTfvcLabelsClient();
    const children = await client.getLabelFolderContents('label-1', '$/Proj/Folder');

    expect(children.map((c: { name: string }) => c.name).sort()).toEqual(['File1.txt', 'Sub']);
  });

  it('getLabelFolderContents orders folders before files, alphabetically within each group', async () => {
    mockGetLabelItems.mockResolvedValue([
      { path: '$/Proj/Folder/zebra.txt', isFolder: false },
      { path: '$/Proj/Folder/Zeta', isFolder: true },
      { path: '$/Proj/Folder/apple.txt', isFolder: false },
      { path: '$/Proj/Folder/Alpha', isFolder: true },
    ]);

    const client = new RestTfvcLabelsClient();
    const children = await client.getLabelFolderContents('label-1', '$/Proj/Folder');

    expect(children.map((c: { name: string; type: string }) => [c.name, c.type])).toEqual([
      ['Alpha', 'folder'],
      ['Zeta', 'folder'],
      ['apple.txt', 'file'],
      ['zebra.txt', 'file'],
    ]);
  });

  it('synthesizes missing ancestor folders for old labels that only recorded a deep, specific path', async () => {
    // Simulates an old label created against a single deep file, with no entries for any of its
    // containing folders (not even the project root) — see formatting.ts parentPath/leafSegment.
    mockGetLabelItems.mockResolvedValue([{ path: '$/Proj/A/B/C/File.txt', isFolder: false }]);

    const client = new RestTfvcLabelsClient();

    const rootChildren = await client.getLabelFolderContents('label-1', '$/Proj');
    expect(rootChildren).toEqual([expect.objectContaining({ path: '$/Proj/A', name: 'A', type: 'folder' })]);

    const aChildren = await client.getLabelFolderContents('label-1', '$/Proj/A');
    expect(aChildren).toEqual([expect.objectContaining({ path: '$/Proj/A/B', name: 'B', type: 'folder' })]);

    const bChildren = await client.getLabelFolderContents('label-1', '$/Proj/A/B');
    expect(bChildren).toEqual([expect.objectContaining({ path: '$/Proj/A/B/C', name: 'C', type: 'folder' })]);

    const cChildren = await client.getLabelFolderContents('label-1', '$/Proj/A/B/C');
    expect(cChildren).toEqual([
      expect.objectContaining({ path: '$/Proj/A/B/C/File.txt', name: 'File.txt', type: 'file' }),
    ]);
  });

  it('wraps unknown errors as a DataAccessError', async () => {
    mockGetLabels.mockRejectedValue(new Error('boom'));
    const client = new RestTfvcLabelsClient();

    await expect(client.getLabels()).rejects.toMatchObject({ kind: 'unknown', message: 'boom' });
  });
});
