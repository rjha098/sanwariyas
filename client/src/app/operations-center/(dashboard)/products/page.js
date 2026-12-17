// FILE: client/src/app/operations-center/(dashboard)/products/page.js
"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useProducts } from "@/hooks/useProducts";
import { useAdminDashboard } from "@/components/admin/AdminDashboardContext";
import AdminSectionCard from "@/components/admin/AdminSectionCard";
import ProductForm from "@/components/admin/ProductForm";
import ProductTable from "@/components/admin/ProductTable";
import CombinedImportPanel from "@/components/admin/CombinedImportPanel";
import InventoryPanel from "@/components/admin/InventoryPanel";
import ColourInventoryPanel from "@/components/admin/ColourInventoryPanel";

const isErrorMessage = (msg) => {
  const m = msg.toLowerCase();
  return m.includes("unable") || m.includes("error") || m.includes("failed");
};

export default function ProductsPage() {
  const { token, isAdmin, user } = useAuth();
  const { showToast } = useAdminDashboard();
  const [refreshKey, setRefreshKey] = useState(0);

  const {
    products,
    productPagination,
    productPage,
    setProductPage,
    productSearch,
    setProductSearch,
    productsLoading,
    productForm,
    setProductForm,
    editingProductId,
    productSaving,
    productMessage,
    deletingProductId,
    seeding,
    resetProductForm,
    handleProductSubmit,
    handleEditProduct,
    handleDeleteProduct,
    handleSeedProducts,
    loadProducts,
  } = useProducts(token);

  // A rollback can remove the last page while an admin is viewing it.
  useEffect(() => {
    if (productPagination.page !== productPage) return;
    const last = Math.max(1, productPagination.pages);
    if (productPage > last) setProductPage(last);
  }, [productPagination, productPage, setProductPage]);

  useEffect(() => {
    if (!productMessage) return;
    showToast(
      productMessage,
      isErrorMessage(productMessage) ? "error" : "success",
    );
  }, [productMessage, showToast]);

  return (
    <AdminSectionCard>
      <section aria-label="Product Management" className="space-y-8">
        <ProductForm
          productForm={productForm}
          setProductForm={setProductForm}
          handleProductSubmit={handleProductSubmit}
          productSaving={productSaving}
          productMessage={productMessage}
          editingProductId={editingProductId}
          resetProductForm={resetProductForm}
          handleSeedProducts={handleSeedProducts}
          seeding={seeding}
        />
        {isAdmin && token && (
          <CombinedImportPanel
            key={user?.id || user?._id || user?.email}
            token={token}
            onImported={() => {
              setRefreshKey((value) => value + 1);
              loadProducts(token, productPage, productSearch);
            }}
          />
        )}
        <ProductTable
          products={products}
          productsLoading={productsLoading}
          productPagination={productPagination}
          productPage={productPage}
          setProductPage={setProductPage}
          productSearch={productSearch}
          setProductSearch={setProductSearch}
          // The hook expects a tab setter; editing now happens in place on this
          // route, so there is no tab to switch and a no-op is correct.
          handleEditProduct={(p) => handleEditProduct(p, () => {})}
          handleDeleteProduct={handleDeleteProduct}
          deletingProductId={deletingProductId}
          loadProducts={loadProducts}
          token={token}
        />
        <ColourInventoryPanel token={token} refreshKey={refreshKey} />
        <InventoryPanel token={token} refreshKey={refreshKey} />
      </section>
    </AdminSectionCard>
  );
}
