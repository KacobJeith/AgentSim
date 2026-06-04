import "server-only";
import { prisma } from "@/lib/db";
import { compileExpression } from "@/lib/runtime/expr";
import { setCompiledFields, type CompiledField } from "@/lib/runtime/world";

/** Load active FieldDefs from the DB, compile their expressions, install in the world. */
export async function reloadFields() {
  let defs: Array<{
    id: string;
    key: string;
    entity: string;
    type: string;
    compute: string;
    expression: string | null;
  }> = [];
  try {
    defs = await prisma.fieldDef.findMany({
      where: { active: true, expression: { not: null } },
      select: { id: true, key: true, entity: true, type: true, compute: true, expression: true },
    });
  } catch {
    return;
  }
  const compiled: CompiledField[] = [];
  for (const d of defs) {
    if (!d.expression) continue;
    try {
      compiled.push({
        id: d.id,
        key: d.key,
        entity: d.entity,
        type: d.type,
        compute: d.compute as CompiledField["compute"],
        expr: compileExpression(d.expression),
      });
    } catch {
      /* skip a def that no longer compiles */
    }
  }
  setCompiledFields(compiled);
}
