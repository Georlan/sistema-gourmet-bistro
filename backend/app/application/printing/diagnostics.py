"""Small physical test and source identifiers, separate from real orders."""

COMPACT_TEST_PRINT_SOURCE_TYPE = "teste_impressao"
RETIRED_TEST_PRINT_SOURCE_TYPES = ("teste_extremo_cardapio", "teste_extremo_garcom")
TARGETED_TEST_PRINT_SOURCE_TYPES = (
    COMPACT_TEST_PRINT_SOURCE_TYPE,
    *RETIRED_TEST_PRINT_SOURCE_TYPES,
)


def render_compact_print_test() -> str:
    # No synthetic order, branding footer, forced cut, or paper feed. The agent
    # applies the locally configured character set, line width and cut policy.
    return "KÔMA Print - Teste\n0123456789 ABCDEFGHIJ\n"
