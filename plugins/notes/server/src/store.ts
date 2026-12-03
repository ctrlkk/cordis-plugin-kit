import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { Note } from "./types.ts";

const notesSchema = z.array(z.object({ id: z.string(), text: z.string(), createdAt: z.string() }));

export function createNotesStore(file: string) {
  let notes: Note[];
  try {
    notes = notesSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (err) {
    if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) {
      throw err;
    }
    notes = [];
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "[]\n", "utf8");
  }

  // 数据很小，同步写入让读改写成为完整操作，避免并发请求覆盖彼此。
  const save = (next: Note[]) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    notes = next;
  };

  return {
    list: () => notes,
    create(text: string) {
      const note: Note = {
        id: randomUUID(),
        text,
        createdAt: new Date().toISOString(),
      };
      save([note, ...notes]);
      return note;
    },
    remove(noteId: string) {
      const next = notes.filter((note) => note.id !== noteId);
      if (next.length === notes.length) return false;
      save(next);
      return true;
    },
  };
}
