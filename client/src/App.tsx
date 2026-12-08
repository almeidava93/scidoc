import { useEffect, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { Workspace } from "../../shared/workspace.ts";

function Toolbar({ editor }: { editor: Editor }) {
  const format = useEditorState({
    editor,
    selector: ({ editor }) => ({
      block: editor.isActive("heading", { level: 1 }) ? "heading1"
        : editor.isActive("heading", { level: 2 }) ? "heading2"
        : editor.isActive("heading", { level: 3 }) ? "heading3"
        : "paragraph",
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList"),
    }),
  });

  return (
    <fieldset className="editor-controls" aria-label="Manuscript formatting">
      <select
        aria-label="Text style"
        value={format.block}
        onChange={(event) => {
          const style = event.currentTarget.value;
          const command = editor.chain().focus();
          if (style === "paragraph") {
            command.setParagraph().run();
          } else {
            const level = style === "heading1" ? 1 : style === "heading2" ? 2 : 3;
            command.setHeading({ level }).run();
          }
        }}
      >
        <option value="paragraph">Body text</option>
        <option value="heading1">Heading 1</option>
        <option value="heading2">Heading 2</option>
        <option value="heading3">Heading 3</option>
      </select>
      <div className="control-group">
        <button type="button" aria-pressed={format.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
          Bold
        </button>
        <button type="button" aria-pressed={format.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
          Italic
        </button>
      </div>
      <div className="control-group">
        <button type="button" aria-pressed={format.bulletList} onClick={() => editor.chain().focus().toggleBulletList().run()}>
          Bullets
        </button>
        <button type="button" aria-pressed={format.orderedList} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          Numbered list
        </button>
      </div>
    </fieldset>
  );
}

export function App() {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [workspaceFailed, setWorkspaceFailed] = useState(false);
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [1, 2, 3] } })],
    editorProps: {
      attributes: {
        "aria-label": "Manuscript",
        "aria-multiline": "true",
        role: "textbox",
      },
    },
  });

  useEffect(() => {
    const controller = new AbortController();
    async function loadWorkspace() {
      try {
        const response = await fetch("/api/workspace", { signal: controller.signal });
        if (!response.ok) {
          throw new Error("Workspace request failed.");
        }
        setWorkspace(await response.json());
      } catch {
        if (!controller.signal.aborted) {
          setWorkspaceFailed(true);
        }
      }
    }
    void loadWorkspace();
    return () => controller.abort();
  }, []);

  return (
    <>
      <header className="app-header">
        <div className="brand">SciDoc</div>
        <div className="workspace-status" role="status">
          {workspace ? "Local workspace" : workspaceFailed ? "Workspace unavailable" : "Opening workspace…"}
        </div>
      </header>
      <main>
        <div className="manuscript-bar">
          <h1>{workspace?.manuscriptTitle ?? "Untitled manuscript"}</h1>
          <span className="draft-status">Session draft · Edits aren’t saved</span>
        </div>
        <section className="editor-shell" aria-label="Manuscript editor">
          {editor && <Toolbar editor={editor} />}
          <EditorContent className="paper" editor={editor} />
        </section>
      </main>
    </>
  );
}
