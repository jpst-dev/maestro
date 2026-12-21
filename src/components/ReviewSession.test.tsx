import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DiffFile, ReviewFindings } from "./ReviewSession";
import type { ReviewRun } from "../lib/reviewSession";

it("renders literal remote content and both sides of the diff", () => {
  const html=renderToStaticMarkup(<DiffFile file={{oldPath:"a",newPath:"a",reason:null,
    lines:[{old:42,new:null,text:"<script>"},{old:null,new:45,text:"after"}]}} />);
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("42");
  expect(html).toContain("45");
});
it("never presents incomplete coverage or an interruption as a clean review", () => {
  for (const state of ["partial","interrupted","failed","stale"] as const) {
    const run={id:"r",state,omitted:["icon.png"],findings:[]} as unknown as ReviewRun;
    const html=renderToStaticMarkup(<ReviewFindings run={run} jump={()=>{}} />);
    expect(html).not.toContain("Nenhum achado");
    expect(html).toContain("icon.png");
  }
});

it("explains a request leaving the queue without suggesting a failed or clean review", () => {
  const run: ReviewRun = {id:"r",reviewId:"project/42",revision:"v1",origin:"manual",createdAt:1,
    state:"not_requested",omitted:[],findings:[]};
  const html = renderToStaticMarkup(<ReviewFindings run={run} jump={()=>{}} />);
  expect(html).toContain("Pedido saiu da fila");
  expect(html).toContain("resultado foi descartado");
  expect(html).not.toContain("Análise incompleta");
  expect(html).not.toContain("Nenhum achado");
});
