import { renderToStaticMarkup } from "react-dom/server";
import { it,expect } from "vitest";
import { InvestigationPreview } from "./ReviewInvestigationDialog";

it("requires explicit approval with exact scope, material and cost before creating or resuming",()=>{
  for(const resume of [false,true]){
    const html=renderToStaticMarkup(<InvestigationPreview preview={{previewId:"only",id:"one",revision:"v",versionId:13,
      sha:"a".repeat(40),source:"local/repository",recovered:true,project:"g/repo",authorId:4,author:"ana",path:"temp/view",resume}}
      account="git.test · conta 7" iid={42} createdAt={1672531200000} previous findings={[{impact:"issue"} as never]} selected={[]} toggle={()=>{}}/>);
    for(const text of ["g/repo","!42","@ana","conta 7","a".repeat(40),"temp/view","local/repository","preservado","Somente diff","análise anterior","HEAD destacado","0 tokens","Sem card",resume?"Retomar":"Criar"]) expect(html).toContain(text);
    expect(html).not.toMatch(/Publicar|Enviar ao Claude|Responder/);
  }
});
