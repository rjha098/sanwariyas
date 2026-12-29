// FILE: client/src/app/operations-center/(dashboard)/products/page.js
"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import {useSearchParams} from "next/navigation";

const sections=[
  ["manage","Manage Products"],
  ["import","Combined Import"],
  ["colour","Color-wise Inventory"],
  ["stock","Inventory & Stock"],
];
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
  return <Suspense fallback={<p>Loading products…</p>}><ProductWorkspace/></Suspense>;
}

function ProductWorkspace() {
  const params=useSearchParams();
  const trigger=useRef(null);
  const panel=useRef(null);
  const [open,setOpen]=useState(false);
  const [notice,setNotice]=useState("");
  const dirty=useRef(new Set());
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

  const options=sections.filter(([key])=>key!=="import" || isAdmin);
  const [view,title]=options.find(([key])=>key===params.get("section")) || options[0];
  function choose(next){
    if(view!==next) {
      if(productSaving || seeding || deletingProductId || (view==="import" &&
         panel.current?.querySelector('[data-import-running="true"]'))) {
        setNotice("Please wait for the current operation to finish.");
        return;
      }
      if((dirty.current.has(view)||(view==="manage" && editingProductId)) &&
          !window.confirm("Keep this draft open and switch sections? Changes are not saved until you submit.")) return;
      const url=new URL(window.location.href);
      if(next==="manage") url.searchParams.delete("section");
      else url.searchParams.set("section",next);
      window.history.replaceState(null,"",url);
    }
    setOpen(false);
    setNotice("");
    trigger.current?.focus();
  }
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
        <div onKeyDown={event=>{
          if(event.key==="Escape"){setOpen(false);trigger.current?.focus();}
        }}>
          <button type="button" ref={trigger} className="flex w-full items-center gap-3 rounded-xl border border-brand-gold/40 p-4 text-left font-semibold text-brand-african"
            aria-expanded={open} aria-controls="product-sections" onClick={()=>setOpen(!open)}>
            <svg width="22" height="22" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M2 5h20M2 12h20M2 19h20"/>
            </svg>{title}
          </button>
          <nav hidden={!open} aria-label="Product sections" id="product-sections">
            <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {options.map(([key,name])=><button type="button" key={key}
                className="rounded-lg border border-brand-gold/30 px-4 py-3 text-left text-sm text-brand-african hover:bg-brand-gold/10 focus-visible:outline-2 aria-current:bg-brand-gold/20"
                aria-current={key===view?"page":undefined} onClick={()=>choose(key)}>{name}</button>)}
            </div>
          </nav>
          {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
        </div>
        {/* Keep controlled forms, file inputs and job observers mounted. */}
        <div ref={panel} onChangeCapture={()=>dirty.current.add(view)}>
        <div hidden={view!=="manage"}>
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
        </div>
        <div hidden={view!=="import"}>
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
        </div>
        <div hidden={view!=="manage"} className="mt-8">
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
        </div>
        <div hidden={view!=="colour"}><ColourInventoryPanel token={token} refreshKey={refreshKey} /></div>
        <div hidden={view!=="stock"}><InventoryPanel token={token} refreshKey={refreshKey} /></div>
        </div>
      </section>
    </AdminSectionCard>
  );
}
