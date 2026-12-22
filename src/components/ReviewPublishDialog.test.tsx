import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReviewPublishDialog } from "./ReviewPublishDialog";
import type { ReviewItem } from "../lib/reviewInbox";
import type { ReviewRun } from "../lib/reviewSession";

it("opens unselected with the destination and literal text, without an enabled publish action",()=>{
  const mr={id:"id",revision:"v",iid:42,scope:{userId:7,projectId:9,instance:"https://gitlab.test"},
    version:{headSha:"abcdef1234"},projectName:"Repo",author:"user"} as ReviewItem;
  const run:ReviewRun={id:"run",reviewId:"id",revision:"v",state:"complete",createdAt:1,origin:"manual",omitted:[],
    findings:[{impact:"<script>",evidence:"evidence",test:"test",suggestion:"suggestion",
      position:{oldPath:"before.ts",newPath:"after.ts",side:"old",line:8}}]};
  const html=renderToStaticMarkup(<ReviewPublishDialog mr={mr} run={run} diff={{files:[],versionId:13,omitted:[]}}
    card={null} simulation={false} close={()=>{}}/>);
  for(const text of ["Repo","!42","gitlab.test","abcdef12","before.ts","after.ts","&lt;script&gt;","Copiar"])expect(html).toContain(text);
  expect(html).not.toContain("checked=");
  expect(html).not.toContain("Publicar 1");
});
