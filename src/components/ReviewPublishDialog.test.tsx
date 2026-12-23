import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReviewPublishDialog } from "./ReviewPublishDialog";
import { PublicationDrafts } from "../lib/reviewPublication";
import type { ReviewItem } from "../lib/reviewInbox";
import type { ReviewRun } from "../lib/reviewSession";

it("opens unselected with an escaped destination and no text or copy controls before confirmation",()=>{
  const mr={id:"id",revision:"v",iid:42,scope:{userId:7,projectId:9,instance:"https://gitlab.test"},
    version:{headSha:"abcdef1234"},projectName:"Repo",author:"user"} as ReviewItem;
  const run:ReviewRun={id:"run",reviewId:"id",revision:"v",state:"complete",createdAt:1,origin:"manual",omitted:[],
    findings:[{impact:"<script>",evidence:"evidence",test:"test",suggestion:"suggestion",
      position:{oldPath:"<script>before.ts",newPath:"after.ts",side:"old",line:8}}]};
  const html=renderToStaticMarkup(<ReviewPublishDialog mr={mr} run={run} diff={{files:[],versionId:13,omitted:[]}}
    card={null} simulation={false} close={()=>{}}/>);
  for(const text of ["Repo","!42","gitlab.test","abcdef12","before.ts","after.ts","&lt;script&gt;"])expect(html).toContain(text);
  expect(html).not.toMatch(/Copiar|Copie|textarea|evidence|checked=/);
  expect(html).not.toContain("Publicar 1");
});

it("keeps the edit and copy controls out of the DOM while revalidating a saved draft",()=>{
  const mr={id:"id",revision:"v",iid:42,localProjectIds:["p"],scope:{userId:7,projectId:9,instance:"https://gitlab.test"},
    version:{headSha:"abcdef12"},projectName:"Repo",author:"user"} as ReviewItem;
  const position={oldPath:"a",newPath:"a",side:"new" as const,line:4};
  const run:ReviewRun={id:"run",reviewId:"id",revision:"v",state:"complete",createdAt:1,origin:"manual",omitted:[],
    findings:[{impact:"impact",evidence:"evidence",test:"test",suggestion:"suggestion",position}]};
  const cache=new PublicationDrafts();
  cache.save(run,2,[{body:"private edit",index:0,position}],mr);
  const html=renderToStaticMarkup(<ReviewPublishDialog mr={mr} run={run} cache={cache} canWrite
    diff={{files:[],versionId:2,omitted:[]}} card={null} simulation={false} close={()=>{}}/>);
  expect(html).not.toMatch(/private edit|Copiar|textarea|Selecionar achado/);
  expect(html).toContain("Conferindo");
});
