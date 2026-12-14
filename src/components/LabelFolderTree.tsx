// Folder tree seeded from the label's scope path; lazily loads children on expand — FR-010, US3.
import * as React from 'react';
import { Tree, renderTreeRow, renderExpandableTreeCell } from 'azure-devops-ui/TreeEx';
import type { ITreeColumn, ITreeRow } from 'azure-devops-ui/TreeEx';
import { TreeItemProvider } from 'azure-devops-ui/Utilities/TreeItemProvider';
import type { ITreeItem, ITreeItemEx } from 'azure-devops-ui/Utilities/TreeItemProvider';
import type { IItemProvider } from 'azure-devops-ui/Utilities/Provider';
import type { IReadonlyObservableValue } from 'azure-devops-ui/Core/Observable';
import type { ISimpleListCell } from 'azure-devops-ui/List';
import type { ISimpleTableCell } from 'azure-devops-ui/Table';
import { tfvcLabelsClient } from '../services/tfvcLabelsClient';
import type { LabelFolderNode, TfvcLabel } from '../models/types';
import { leafSegment } from '../common/formatting';
import { strings } from '../common/strings';

export interface LabelFolderTreeProps {
  label: TfvcLabel;
  selectedPath: string | null;
  onSelectNode: (path: string) => void;
}

interface FolderCellData extends ISimpleTableCell {
  name: ISimpleListCell;
}

// Placeholder id for the single "loading" child inserted while a folder's real children are fetched.
const LOADING_PLACEHOLDER_ID = '__loading__';

const columns: ITreeColumn<FolderCellData>[] = [
  { id: 'name', renderCell: renderExpandableTreeCell, width: -100, hierarchical: true },
];

function createLoadingPlaceholder(): ITreeItem<FolderCellData> {
  return { id: LOADING_PLACEHOLDER_ID, data: { name: { text: strings.folderTreeLoading } } };
}

function buildTreeItem(node: LabelFolderNode): ITreeItem<FolderCellData> {
  const item: ITreeItem<FolderCellData> = {
    id: node.path,
    data: { name: { text: node.name, iconProps: { iconName: 'FabricFolder' } } },
  };
  if (node.hasChildren) {
    item.childItems = [createLoadingPlaceholder()];
  }
  return item;
}

// The tree's itemProvider prop accepts items that may individually be wrapped in an observable;
// TreeItemProvider never wraps them, so this alias widens the type to satisfy that contract.
type TreeCellItemProvider = IItemProvider<ITreeItemEx<FolderCellData> | IReadonlyObservableValue<ITreeItemEx<FolderCellData>>>;

export const LabelFolderTree: React.FC<LabelFolderTreeProps> = ({ label, selectedPath, onSelectNode }) => {
  const [treeItemProvider, setTreeItemProvider] = React.useState<TreeItemProvider<FolderCellData> | null>(null);
  const loadedPaths = React.useRef(new Set<string>());
  // Every folder node the tree currently knows about (loaded or not yet expanded), keyed by its
  // TFVC path. This lets a path be located and expanded even while it isn't visible yet — e.g.
  // when a folder is opened from the contents panel (double-click) rather than clicked in the tree.
  const nodesByPath = React.useRef(new Map<string, ITreeItem<FolderCellData>>());

  const loadChildren = React.useCallback(
    async (path: string): Promise<LabelFolderNode[]> => {
      const items = await tfvcLabelsClient.getLabelFolderContents(label.id, path);
      return items
        .filter((item) => item.type === 'folder')
        .map((item) => ({ path: item.path, name: item.name, parentPath: path, hasChildren: true }));
    },
    [label.id]
  );

  React.useEffect(() => {
    let cancelled = false;
    loadedPaths.current = new Set();
    nodesByPath.current = new Map();
    void (async () => {
      const children = await loadChildren(label.scopePath);
      if (cancelled) {
        return;
      }
      const childItems = children.map(buildTreeItem);
      const rootItem: ITreeItem<FolderCellData> = {
        id: label.scopePath,
        data: { name: { text: leafSegment(label.scopePath) || label.scopePath, iconProps: { iconName: 'FabricFolder' } } },
        expanded: true,
        childItems: childItems.length > 0 ? childItems : undefined,
      };
      loadedPaths.current.add(label.scopePath);
      nodesByPath.current.set(label.scopePath, rootItem);
      children.forEach((node, index) => nodesByPath.current.set(node.path, childItems[index]));
      setTreeItemProvider(new TreeItemProvider<FolderCellData>([rootItem]));
    })();
    return () => {
      cancelled = true;
    };
  }, [label.id, label.scopePath, loadChildren]);

  // Fetches and splices in a folder's children (if not already loaded), registering the new
  // child nodes by path so they can later be found/expanded even before they're made visible.
  const loadAndRegisterChildren = React.useCallback(
    (provider: TreeItemProvider<FolderCellData>, node: ITreeItem<FolderCellData>): Promise<void> => {
      const path = node.id;
      if (!path || loadedPaths.current.has(path)) {
        return Promise.resolve();
      }
      const placeholder = node.childItems?.[0];
      return loadChildren(path).then((children) => {
        loadedPaths.current.add(path);
        const childItems = children.map(buildTreeItem);
        provider.splice(node, placeholder ? [placeholder] : undefined, [{ items: childItems }]);
        children.forEach((child, index) => nodesByPath.current.set(child.path, childItems[index]));
      });
    },
    [loadChildren]
  );

  const handleToggle = React.useCallback(
    (_event: React.SyntheticEvent<HTMLElement>, treeItem: ITreeItemEx<FolderCellData>) => {
      if (!treeItemProvider) {
        return;
      }
      const underlyingItem = treeItem.underlyingItem;
      if (!underlyingItem.id) {
        return;
      }
      treeItemProvider.toggle(underlyingItem);
      if (underlyingItem.expanded) {
        void loadAndRegisterChildren(treeItemProvider, underlyingItem);
      }
    },
    [treeItemProvider, loadAndRegisterChildren]
  );

  // Keeps the tree in sync when the selected folder changes from outside a direct tree click —
  // e.g. a folder was "opened" via double-click in the contents panel — by expanding (and lazily
  // loading) that node. No-ops for a path the tree doesn't know about yet or is already expanded.
  React.useEffect(() => {
    if (!treeItemProvider || !selectedPath) {
      return;
    }
    const node = nodesByPath.current.get(selectedPath);
    if (!node) {
      return;
    }
    if (!node.expanded) {
      treeItemProvider.toggle(node);
    }
    void loadAndRegisterChildren(treeItemProvider, node);
  }, [treeItemProvider, selectedPath, loadAndRegisterChildren]);

  const handleSelect = React.useCallback(
    (_event: React.SyntheticEvent<HTMLElement>, treeRow: ITreeRow<FolderCellData>) => {
      const path = treeRow.data.underlyingItem.id;
      if (path) {
        onSelectNode(path);
      }
    },
    [onSelectNode]
  );

  const renderRow = React.useCallback(
    (rowIndex: number, item: ITreeItemEx<FolderCellData>, details: Parameters<typeof renderTreeRow<FolderCellData>>[2]) => {
      const isSelected = item.underlyingItem.id !== undefined && item.underlyingItem.id === selectedPath;
      return renderTreeRow(rowIndex, item, details, columns, undefined, isSelected ? 'selected' : undefined, item.underlyingItem.id);
    },
    [selectedPath]
  );

  if (!treeItemProvider) {
    return null;
  }

  return (
    <Tree<FolderCellData>
      className="tfvc-label-folder-tree"
      columns={columns}
      itemProvider={treeItemProvider as unknown as TreeCellItemProvider}
      renderRow={renderRow}
      onSelect={handleSelect}
      onActivate={handleSelect}
      onToggle={handleToggle}
      showHeader={false}
      scrollable={false}
    />
  );
};

