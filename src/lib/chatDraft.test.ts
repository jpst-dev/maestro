import { expect, it } from "vitest";
import { restoreDraft } from "./chatDraft";

it("o texto que não saiu volta ao campo sem apagar o que já foi escrito depois", () => {
  expect(restoreDraft("corrija o frete", "")).toBe("corrija o frete");
  expect(restoreDraft("corrija o frete", "  \n")).toBe("corrija o frete");
  expect(restoreDraft("corrija o frete", "e os testes")).toBe("corrija o frete\n\ne os testes");
});
