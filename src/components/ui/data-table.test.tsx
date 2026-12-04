// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DataTable, type DataTableColumn } from "./data-table";

type Row = { id: string; name: string; status: string; amount: number };
const rows: Row[] = [
  { id: "1", name: "Zoe", status: "open", amount: 30 },
  { id: "2", name: "Ana", status: "paid", amount: 10 },
  { id: "3", name: "Mia", status: "paid", amount: 20 },
];
const columns: DataTableColumn<Row>[] = [
  { key: "name", header: "Name", cell: (r) => r.name, sortValue: (r) => r.name },
  { key: "status", header: "Status", cell: (r) => r.status },
  { key: "amount", header: "Amount", cell: (r) => `$${r.amount}`, sortValue: (r) => r.amount, numeric: true },
];

describe("DataTable", () => {
  it("searches, filters, sorts and pages rows", () => {
    render(<DataTable rows={rows} columns={columns} rowKey={(r) => r.id} pageSize={2} filter={{ label: "Status", value: (r) => r.status }} />);
    expect(screen.getByText("Zoe")).toBeTruthy();
    expect(screen.getByText("Ana")).toBeTruthy();
    expect(screen.queryByText("Mia")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText("Mia")).toBeTruthy();
    expect(screen.queryByText("Zoe")).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ana" } });
    expect(screen.getByText("Ana")).toBeTruthy();
    expect(screen.queryByText("Mia")).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    const table = screen.getByRole("table");
    const names = within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0]?.textContent);
    expect(names).toEqual(["Ana", "Mia"]);
  });

  it("renders loading, error, no-access and empty states", () => {
    const { rerender } = render(<DataTable rows={[]} columns={columns} rowKey={(r) => r.id} loading />);
    expect(screen.getByLabelText("Loading records")).toBeTruthy();

    rerender(<DataTable rows={[]} columns={columns} rowKey={(r) => r.id} error="RPC failed" />);
    expect(screen.getByRole("alert").textContent).toContain("RPC failed");

    rerender(<DataTable rows={[]} columns={columns} rowKey={(r) => r.id} noAccess />);
    expect(screen.getByText("No access")).toBeTruthy();

    rerender(<DataTable rows={[]} columns={columns} rowKey={(r) => r.id} emptyTitle="No bookings" />);
    expect(screen.getByText("No bookings")).toBeTruthy();
  });
});
