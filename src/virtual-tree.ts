import * as siyuan from "siyuan";

export interface TreeItem {
    occurrenceKey: string;
    id: string;
    notebookId: string;
    kind: "notebook" | "document";
    depth: number;
    subFileCount: number;
    unavailable?: boolean;
}

interface TreeModel {
    roots: TreeItem[];
    getItem(key: string): TreeItem | undefined;
    project(): void;
}

interface TreeController {
    model: TreeModel;
    options: { element: HTMLElement; scrollElement?: HTMLElement };
    findItem(notebookId: string, id: string): TreeItem | undefined;
    locate(notebookId: string, id: string, options: { select: boolean; scroll: boolean }): Promise<HTMLElement | undefined>;
    select(key: string, options?: { scroll?: boolean; range?: boolean; toggle?: boolean }, userAction?: boolean): Promise<void>;
    isExpanded(key: string): boolean;
    toggle(key: string, expanded: boolean, userAction: boolean): Promise<void>;
    render(): void;
    scheduleRender(): void;
}

// The bundled Siyuan types predate the virtual tree exposed by desktop file models.
const desktopAPI = siyuan as typeof siyuan & {
    getAllModels?: () => { files: { docTree?: TreeController }[] };
};

export function getVirtualTree(panel: HTMLElement): TreeController | undefined {
    return desktopAPI.getAllModels?.().files.find(({ docTree }) =>
        docTree?.model && panel.contains(docTree.options?.element))?.docTree;
}

export function focusVirtualTree(tree: TreeController, target: TreeItem, panel: HTMLElement): () => void {
    const { model } = tree;
    const viewport = tree.options.scrollElement ?? tree.options.element;
    const originalProject = model.project;
    const originalSelect = tree.select;
    const previousScrollTop = viewport.scrollTop;
    const key = target.occurrenceKey;

    model.project = function () {
        const focused = this.getItem(key);
        const roots = this.roots;
        // The host still looks up paths using all notebooks. Scope only its synchronous
        // row projection so pagination, keyboard navigation and scroll height use the subtree.
        this.roots = focused && !focused.unavailable ? [focused] : [];
        try {
            originalProject.call(this);
        } finally {
            this.roots = roots;
        }
    };
    tree.select = function (candidate, options, userAction) {
        if (candidate !== key && !candidate.startsWith(key + "/")) return Promise.resolve();
        return originalSelect.call(this, candidate, options, userAction);
    };

    panel.style.setProperty("--doctree-focus-depth", String(target.depth));
    model.project();
    viewport.scrollTop = 0;
    tree.scheduleRender();
    void tree.select(key, { scroll: false });
    if ((target.kind === "notebook" || target.subFileCount > 0) && !tree.isExpanded(key)) {
        void tree.toggle(key, true, false);
    }

    return () => {
        model.project = originalProject;
        tree.select = originalSelect;
        panel.style.removeProperty("--doctree-focus-depth");
        model.project();
        tree.render();
        viewport.scrollTop = previousScrollTop;
        tree.scheduleRender();
    };
}
