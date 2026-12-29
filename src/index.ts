import { fetchSyncPost, type IProtyle, Plugin } from "siyuan";
import "@/index.scss";
import { focusVirtualTree, getVirtualTree } from "./virtual-tree";

const STORAGE_NAME = "config";
const TREE_PANEL = ".file-tree.sy__file";
const NOTEBOOK_PREFIX = "notebook:";

interface FocusTarget {
    id: string;
    notebook: boolean;
    notebookId?: string;
}

interface TreeSelection {
    id: string;
    notebookId: string;
}

interface FileTree {
    element: HTMLElement;
    getSelectedItems?: () => TreeSelection[];
}

interface TreeMenuDetail {
    menu: { addItem(item: { icon: string; label: string; click: () => void }): void };
    elements: NodeListOf<HTMLElement>;
    items?: TreeSelection[];
    type: string;
}

function treeTarget(row?: HTMLElement, item?: TreeSelection, type?: string): FocusTarget | undefined {
    const notebook = type === "notebook" || row?.dataset.type === "navigation-root"
        || !!item?.notebookId && item.id === item.notebookId;
    const id = notebook
        ? item?.notebookId || row?.closest<HTMLElement>("ul[data-url]")?.dataset.url
        : item?.id || row?.dataset.nodeId;
    if (id) return { id, notebook, notebookId: item?.notebookId };
}

export default class DocTreeFocusPlugin extends Plugin {
    private revision = 0;
    private unfocus?: () => void;
    private saveQueue = Promise.resolve();

    onload() {
        this.eventBus.on("open-menu-doctree", this.addFocusAction);
        this.addCommand({
            langKey: "focus",
            hotkey: "",
            fileTreeCallback: (files: FileTree) => {
                const panel = files?.element?.closest<HTMLElement>(TREE_PANEL);
                if (!panel?.isConnected) return;

                // A virtual tree can have a selection even when its rows are not mounted.
                const items = files.getSelectedItems?.();
                const rows = items ? undefined : files.element.querySelectorAll<HTMLElement>("li.b3-list-item--focus");
                if ((items ?? rows).length !== 1) return;
                const target = treeTarget(rows?.[0], items?.[0]);
                if (target) this.focusAndSave(target, panel, rows?.[0]);
            },
            editorCallback: (editor: IProtyle) => {
                const id = editor?.block?.rootID;
                if (!id || editor.element?.isConnected === false) return;
                const panels = document.querySelectorAll<HTMLElement>(TREE_PANEL);
                if (panels.length !== 1) return;
                this.focusAndSave({ id, notebook: false, notebookId: editor.notebookId }, panels[0]);
            },
        });
    }

    async onLayoutReady() {
        const revision = this.revision;
        try {
            const data = await this.loadData(STORAGE_NAME);
            const saved = data?.focusedDocId;
            if (typeof saved !== "string" || !saved || revision !== this.revision) return;

            const notebook = saved.startsWith(NOTEBOOK_PREFIX);
            const id = notebook ? saved.slice(NOTEBOOK_PREFIX.length) : saved;
            if (!id || id === "null") return;

            const target = { id, notebook };
            const panel = await this.waitForTree(target);
            if (panel && revision === this.revision) await this.focus(target, panel);
        } catch (error) {
            console.error("Failed to restore document tree focus", error);
        }
    }

    onunload() {
        this.eventBus.off("open-menu-doctree", this.addFocusAction);
        this.revision++;
        this.unfocus?.();
    }

    private addFocusAction = ({ detail }: { detail: TreeMenuDetail }) => {
        const row = detail.elements?.[0];
        const target = treeTarget(row, detail.items?.[0], detail.type);
        const panel = row?.closest<HTMLElement>(TREE_PANEL) || document.querySelector<HTMLElement>(TREE_PANEL);
        if (!target || !panel) return;

        detail.menu.addItem({
            icon: "iconFocus",
            label: this.i18n.focus,
            click: () => this.focusAndSave(target, panel, row),
        });
    };

    private focusAndSave(target: FocusTarget, panel: HTMLElement, row?: HTMLElement) {
        void this.focus(target, panel, row, true).catch(error => {
            console.error("Failed to focus the document tree", error);
        });
    }

    private async focus(target: FocusTarget, panel: HTMLElement, row?: HTMLElement, save = false) {
        const revision = ++this.revision;
        const tree = getVirtualTree(panel);
        let clearTree: () => void;

        if (tree) {
            let notebookId = target.notebook ? target.id : target.notebookId;
            if (!notebookId) {
                const response = await fetchSyncPost("/api/filetree/getPathByID", { id: target.id });
                if (response.code !== 0) return;
                notebookId = response.data?.notebook;
            }
            if (!notebookId || revision !== this.revision) return;

            let item = tree.findItem(notebookId, target.id);
            if (!item && !target.notebook) {
                await tree.locate(notebookId, target.id, { select: false, scroll: false });
                item = tree.findItem(notebookId, target.id);
            }
            if (!item || item.unavailable || revision !== this.revision || !panel.isConnected) return;

            this.unfocus?.();
            clearTree = focusVirtualTree(tree, item, panel);
            panel.classList.add("doctree-focus-virtual");
        } else {
            const focusRow = row && panel.contains(row) ? row : this.findLegacyRow(panel, target);
            if (!focusRow) return;

            this.unfocus?.();
            clearTree = this.focusLegacyTree(panel, focusRow, target.notebook);
        }

        panel.classList.add("doctree-focus-active");
        const button = this.addExitButton(panel);
        this.unfocus = () => {
            button?.remove();
            panel.classList.remove("doctree-focus-active", "doctree-focus-virtual");
            clearTree();
            this.unfocus = undefined;
        };

        if (save) this.saveFocus(target.notebook ? NOTEBOOK_PREFIX + target.id : target.id);
    }

    private findLegacyRow(panel: HTMLElement, target: FocusTarget) {
        const id = CSS.escape(target.id);
        return panel.querySelector<HTMLElement>(target.notebook
            ? `ul[data-url="${id}"] > li[data-type="navigation-root"]`
            : `li[data-node-id="${id}"]`);
    }

    private waitForTree(target: FocusTarget): Promise<HTMLElement | undefined> {
        const find = () => {
            const panel = document.querySelector<HTMLElement>(TREE_PANEL);
            if (!panel) return;
            const tree = getVirtualTree(panel);
            if (tree ? tree.model.roots.length : this.findLegacyRow(panel, target)) return panel;
        };
        const panel = find();
        if (panel) return Promise.resolve(panel);

        return new Promise(resolve => {
            const observer = new MutationObserver(() => {
                const treePanel = find();
                if (treePanel) finish(treePanel);
            });
            const timeout = window.setTimeout(() => finish(), 10000);
            const finish = (treePanel?: HTMLElement) => {
                observer.disconnect();
                window.clearTimeout(timeout);
                resolve(treePanel);
            };
            observer.observe(document.body, { childList: true, subtree: true });
        });
    }

    private focusLegacyTree(panel: HTMLElement, row: HTMLElement, notebook: boolean): () => void {
        if (notebook) {
            panel.querySelectorAll("ul[data-url]").forEach(list => {
                list.classList.toggle("doctree-hidden", list !== row.parentElement);
            });
        } else {
            const children = row.nextElementSibling;
            panel.querySelectorAll(".b3-list-item").forEach(item => {
                const isChild = children?.matches("ul") && children.contains(item);
                item.classList.toggle("doctree-hidden", item !== row && !isChild);
            });
        }
        row.classList.add("doctree-focused");
        const tooltips = row.querySelectorAll(
            '[data-type="more-file"].b3-tooltips__nw, [data-type="new"].b3-tooltips__nw, .counter.b3-tooltips__nw'
        );
        if (!notebook) tooltips.forEach(tip => tip.classList.replace("b3-tooltips__nw", "b3-tooltips__w"));

        return () => {
            panel.querySelectorAll(".doctree-hidden").forEach(item => item.classList.remove("doctree-hidden"));
            row.classList.remove("doctree-focused");
            if (!notebook) tooltips.forEach(tip => tip.classList.replace("b3-tooltips__w", "b3-tooltips__nw"));
        };
    }

    private addExitButton(panel: HTMLElement) {
        const toolbar = panel.querySelector(":scope > .block__icons");
        if (!toolbar) return;

        const button = document.createElement("button");
        button.type = "button";
        button.dataset.type = "exit-focus";
        button.className = "block__icon b3-tooltips b3-tooltips__sw";
        button.innerHTML = '<svg><use xlink:href="#iconBack"></use></svg>';
        button.setAttribute("aria-label", this.i18n.exitFocus);
        button.addEventListener("click", () => {
            this.revision++;
            this.unfocus?.();
            this.saveFocus(null);
        });

        const logo = toolbar.querySelector(".block__logo");
        if (logo) logo.after(button);
        else toolbar.prepend(button);
        return button;
    }

    private saveFocus(focusedDocId: string | null) {
        this.saveQueue = this.saveQueue.then(() => this.saveData(STORAGE_NAME, { focusedDocId })).catch(error => {
            console.error("Failed to save document tree focus", error);
        });
    }
}
