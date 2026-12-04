import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { TransactionsView } from "@/components/portal/money-views";

export const dynamic = "force-dynamic";

export default function AdminTransactionsPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/transactions"
      title="Transactions"
      description="Ledger movements, payments and refunds. Stripe references stay masked and rows are read-only."
    >
      <TransactionsView />
    </GatedPortalPage>
  );
}
