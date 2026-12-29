"use client";

import {useAuth} from "@/hooks/useAuth";
import OrderInquiries from "@/components/orders/OrderInquiries";
import AdminSectionCard from "@/components/admin/AdminSectionCard";

export default function OrderInquiryPage() {
  const {token,user,isAdmin}=useAuth();
  if(!token || !isAdmin) return <p>Administrator access required.</p>;
  return <AdminSectionCard><OrderInquiries key={user?.id||user?.email} token={token} admin/></AdminSectionCard>;
}
