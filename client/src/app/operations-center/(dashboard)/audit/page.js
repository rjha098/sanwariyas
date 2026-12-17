// FILE: client/src/app/operations-center/(dashboard)/audit/page.js
"use client";

import { useAuth } from "@/hooks/useAuth";
import AdminSectionCard from "@/components/admin/AdminSectionCard";
import AuditLogPanel from "@/components/admin/AuditLogPanel";

export default function AuditPage() {
  const { token } = useAuth();
  return (
    <AdminSectionCard>
      <AuditLogPanel token={token} />
    </AdminSectionCard>
  );
}
