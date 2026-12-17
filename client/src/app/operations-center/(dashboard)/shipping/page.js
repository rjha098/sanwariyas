// FILE: client/src/app/operations-center/(dashboard)/shipping/page.js
"use client";

import { useAuth } from "@/hooks/useAuth";
import AdminSectionCard from "@/components/admin/AdminSectionCard";
import ShippingAdminPanel from "@/components/admin/ShippingAdminPanel";

export default function ShippingPage() {
  const { token } = useAuth();
  return (
    <AdminSectionCard>
      <ShippingAdminPanel token={token} />
    </AdminSectionCard>
  );
}
