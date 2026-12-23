/** Arquivos alterados de mentira da prévia: o que estava no último commit e o que está no disco. */
type Sample = { status: "M" | "?"; head: string | null; text: string };

const calculator = (body: string) => `using Loja.Models;

namespace Loja.Pedidos;

public class FreteCalculator
{
    private readonly ITabelaDeFrete Tabela;

    public FreteCalculator(ITabelaDeFrete tabela)
    {
        Tabela = tabela;
    }

    public decimal Calcular(Pedido pedido)
    {
        var itens = pedido.Itens.Sum(i => i.Preco * i.Quantidade);
${body}
    }

    public bool Gratis(Pedido pedido) => pedido.Cliente.FreteGratis;
}
`;
const controller = (total: string) => `using Microsoft.AspNetCore.Mvc;

namespace Loja.Pedidos;

[ApiController]
[Route("pedidos")]
public class PedidoController : ControllerBase
{
    private readonly IPedidos _pedidos;
    private readonly FreteCalculator _frete;

    public PedidoController(IPedidos pedidos, FreteCalculator frete)
    {
        _pedidos = pedidos;
        _frete = frete;
    }

    [HttpGet("{id}/total")]
    public ActionResult<TotalDto> Total(int id)
    {
        var pedido = _pedidos.Obter(id);
        ${total}
    }
}
`;
const notes = (rule: string) => `# Frete

O frete sai da tabela por CEP e faixa de valor.

${rule}
`;
const test = (name: string, call: string) => `public class ${name}
{
    [Fact]
    public void Usa_o_total_com_desconto()
    {
        var pedido = Pedidos.ComDesconto(0.10m, total: 200m);
        Assert.Equal(18.90m, ${call});
    }
}
`;

/** Mudanças da tarefa em pastas de exemplo (a edição ME abre com estas). */
export const FREIGHT: Record<string, Sample> = {
  "src/Pedidos/FreteCalculator.cs": {
    status: "M",
    head: calculator("        return Tabela.Buscar(itens, pedido.Cep);"),
    text: calculator("        var comDesconto = itens * (1 - pedido.Cliente.Desconto);\n        return Tabela.Buscar(Math.Round(comDesconto, 2), pedido.Cep);"),
  },
  "src/Pedidos/PedidoController.cs": {
    status: "M",
    head: controller("return new TotalDto(pedido.Total);"),
    text: controller("return new TotalDto(pedido.Total, _frete.Calcular(pedido));"),
  },
  "tests/Pedidos/FreteCalculatorTests.cs": { status: "?", head: null, text: test("FreteCalculatorTests", "_frete.Calcular(pedido)") },
  "docs/frete.md": { status: "M", head: notes("O desconto do cliente não muda o frete."), text: notes("O desconto do cliente entra antes da busca na tabela.") },
};

export const STORE_TEST = test("PedidoControllerTests", "_controller.Total(pedido.Id).Desconto");
