// Every table, column, rpc and edge function the code names must exist. PostgREST rejects the whole request for one
// unknown column, and callers that ignore the error then see "no data" forever.
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Known gaps. The columns come from migrations that were committed but never applied; the rpcs have fallbacks.
const KNOWN = /^(column personas\.(finetune_\w+|last_finetuned_at)|column profiles\.(default_heygen_\w+|saved_heygen_avatars)|rpc (exec_sql|increment_agent_stats|increment_council_karma|match_council_memory|match_knowledge|mavis_autonomy_increment|search_persona_memories))( \(|$)/;

function mismatches() {
  const types = fs.readFileSync('src/integrations/supabase/types.ts','utf8');
  const sf = ts.createSourceFile('t.ts', types, ts.ScriptTarget.Latest, true);
  const tables: Record<string, Set<string>> = {}, rpcs = new Set<string>();
  (function walk(n: any){
    if (ts.isPropertySignature(n) && ['Tables','Views','Functions'].includes(n.name.getText()) && n.type && ts.isTypeLiteralNode(n.type)) {
      for (const m of n.type.members) {
        const name = m.name.getText().replace(/"/g,'');
        if (n.name.getText()==='Functions') { rpcs.add(name); continue; }
        const row = (m as any).type?.members?.find((x: any)=>x.name.getText()==='Row');
        if (row) tables[name] = new Set(row.type.members.map((x: any)=>x.name.getText().replace(/"/g,'')));
      }
    }
    ts.forEachChild(n, walk);
  })(sf);
  const fnDirs = new Set(fs.readdirSync('supabase/functions'));
  const files = [];
  (function list(d: string){ for (const e of fs.readdirSync(d,{withFileTypes:true})) { const p=path.join(d,e.name); if (e.isDirectory()) { if (!/node_modules|__tests__|_archive|integrations$/.test(e.name)) list(p); } else if (/\.tsx?$/.test(e.name) && !/\.test\.|types\.ts$/.test(e.name)) files.push(p); } })('src');
  (function list(d: string){ for (const e of fs.readdirSync(d,{withFileTypes:true})) { const p=path.join(d,e.name); if (e.isDirectory()) { if (!/__tests__|_archive/.test(e.name)) list(p); } else if (/\.ts$/.test(e.name) && !/\.test\./.test(e.name)) files.push(p); } })('supabase/functions');
  const out = new Map<string, string[]>();
  const add=(k: string, f: string, line: number)=>{ if(!out.has(k)) out.set(k,[]); out.get(k).push(f+':'+line); };
  for (const f of files) {
    const s = ts.createSourceFile(f, fs.readFileSync(f,'utf8'), ts.ScriptTarget.Latest, true);
    (function walk(n: any){
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const m = n.expression.name.text, a0 = n.arguments[0];
        const line = s.getLineAndCharacterOfPosition(n.expression.name.getStart()).line+1;
        const lit = a0 && ts.isStringLiteralLike(a0) ? a0.text : null;
        if (m==='rpc' && lit && !rpcs.has(lit)) add('rpc '+lit, f, line);
        if (m==='invoke' && lit && /functions/.test(n.expression.expression.getText()) && !fnDirs.has(lit.split(/[/?]/)[0])) add('function '+lit, f, line);
        if (m==='from' && lit && !/storage|Array|Buffer/.test(n.expression.expression.getText())) {
          if (!tables[lit]) add('table '+lit, f, line);
          else {
            let cur: any = n;
            while (cur.parent && ts.isPropertyAccessExpression(cur.parent) && ts.isCallExpression(cur.parent.parent)) {
              const meth = cur.parent.name.text, call = cur.parent.parent, x = call.arguments[0];
              const ln = s.getLineAndCharacterOfPosition(cur.parent.name.getStart()).line+1;
              const chk = (c: string) => { if (c && !tables[lit].has(c)) add(`column ${lit}.${c} (${meth})`, f, ln); };
              if (x && /^(insert|update|upsert)$/.test(meth)) for (const o of ts.isArrayLiteralExpression(x)?x.elements:[x]) if (ts.isObjectLiteralExpression(o)) for (const p of o.properties) if ((ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p)) && !ts.isComputedPropertyName(p.name)) chk(p.name.getText().replace(/['"]/g,''));
              if (x && ts.isStringLiteralLike(x)) {
                if (meth==='select') { let t=x.text, prev; do { prev=t; t=t.replace(/[\w:!]+\s*\([^()]*\)/g,''); } while(t!==prev); for (let c of t.split(',')) { c=c.trim(); if(!c||c==='*'||c==='count') continue; if (c.includes(':') && !c.includes('::')) c=c.split(':')[1]; c=c.split('::')[0].split('->')[0].trim(); chk(c); } }
                else if (/^(eq|neq|gt|gte|lt|lte|is|in|order|ilike|like|not|contains)$/.test(meth) && !x.text.includes('.')) chk(x.text.split('->')[0]);
              }
              cur = call;
            }
          }
        }
      }
      ts.forEachChild(n, walk);
    })(s);
  }
  return [...out].map(([k, v]) => `${k} @ ${v[0]}`).filter((line) => !KNOWN.test(line.split(" @ ")[0]));
}

describe("database names used in code", () => {
  it("all exist in the schema", () => {
    expect(mismatches()).toEqual([]);
  }, 60_000);
});
