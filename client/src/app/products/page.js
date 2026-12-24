// FILE: client/src/app/products/page.js
// PURPOSE: PRODUCTS LISTING PAGE — shown at URL "/products"

"use client";

import { Suspense, useState, useEffect, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
// import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import ShopProductCard from "@/components/shop/ShopProductCard";
import { ProductGridSkeleton } from "@/components/ui/LoadingSkeleton";
import { fetchProducts, fetchProductCategories } from "@/lib/api";
import { redirect } from "next/navigation";
import { SHOP_ENABLED } from "@/lib/shopConfig";
import "./shop-catalog.css";

function ProductsContent(){
  const params=useSearchParams();
  const [options,setOptions]=useState({});
  useEffect(()=>{
    let active=true;
    fetchProductCategories().then(data=>{
      if(active)setOptions(data || {});
    }).catch(()=>{if(active)setOptions({failed:true})});
    return ()=>{active=false};
  },[]);
  return <Listing key={params.toString()} params={params} options={options}/>;
}

function Listing({params,options}){
  const router=useRouter();
  const category=(params.get("category")||"").slice(0,100);
  const fabric=(params.get("fabric")||"").slice(0,100);
  const search=(params.get("search")||"").slice(0,80).trim();
  const page=Math.max(1,Math.min(83334,parseInt(params.get("page"),10)||1));
  const categories=options.categories||[], fabrics=options.fabrics||[];
  const [draft,setDraft]=useState(search);
  const [result,setResult]=useState(null);
  const [retry,setRetry]=useState(0);
  const [hits,setHits]=useState([]);
  const [active,setActive]=useState(-1);
  const [open,setOpen]=useState(false);
  const box=useRef(null);
  const term=draft.trim();
  const loading=!result;
  const products=result?.products||[];
  const pagination=result?.pagination||{total:0,pages:0};
  const pageNumbers=[page-2,page-1,page,page+1,page+2].filter(p=>p>1&&p<pagination.pages);
  const change=patch=>{
    const values={category,fabric,search:term,page:1,...patch};
    const q=new URLSearchParams();
    for(const [key,value] of Object.entries(values)){
      if(value && !(key==="page" && value===1))q.set(key,value);
    }
    setOpen(false);
    router.push("/products"+(q.size?"?"+q:""));
  };
  const reset=()=>{setDraft("");change({category:"",fabric:"",search:""})};
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    fetchProducts({category,fabric,search,page,limit:12},signal)
      .then(data=>{if(!signal.aborted)setResult(data)})
      .catch(()=>{if(!signal.aborted)setResult({failed:true})});
    return ()=>controller.abort();
  },[category,fabric,search,page,retry]);
  useEffect(()=>{
    if(!open || term.length<2)return;
    const controller=new AbortController();
    const {signal}=controller;
    const id=setTimeout(()=>{
      fetchProducts({category,fabric,search:term,limit:5},signal)
        .then(data=>{if(!signal.aborted)setHits(data.products||[])})
        .catch(()=>{if(!signal.aborted)setHits([])});
    },280);
    return ()=>{clearTimeout(id);controller.abort()};
  },[category,fabric,term,open]);
  const show=open && hits.length>0;
  const choose=p=>router.push("/products/"+encodeURIComponent(p.slug));
  const update=value=>{setDraft(value);setOpen(true);setHits([]);setActive(-1)};
  return (
    <>
      <div className="sw-page sw-page-enter">
        <main id="main-content" className="min-h-screen">
          <div className="sw-container pb-16">
            <header className="sw-catalog">
              <h1>Shop the collection</h1>
              <form role="search" onSubmit={e=>{
                e.preventDefault();
                if(show&&hits[active])choose(hits[active]);else change({});
              }}>
                <div className="sw-query" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false)}}>
                  <input type="search" maxLength={80} value={draft} ref={box} role="combobox" aria-label="Search products by name, SKU, colour or fabric" placeholder="Name, SKU, colour or fabric"
                    aria-expanded={show} aria-controls="sw-results" aria-autocomplete="list" autoComplete="off"
                    aria-activedescendant={show && active>=0 ? "sw-hit-"+active:undefined}
                    onChange={e=>update(e.target.value)}
                    onFocus={()=>setOpen(true)}
                    onKeyDown={e=>{
                      if(e.key==="Escape"){e.preventDefault();setOpen(false);setActive(-1)}
                      if(show && ["ArrowDown","ArrowUp"].includes(e.key)){
                        e.preventDefault();
                        setActive(n=>e.key==="ArrowDown"?(n+1)%hits.length:n<=0?hits.length-1:n-1);
                      }
                    }}/>
                  <ul id="sw-results" hidden={!show} role="listbox" aria-label="Matching products">
                    {hits.map((p,i)=><li key={p._id} role="option" id={"sw-hit-"+i}
                      aria-selected={i===active} onMouseDown={e=>e.preventDefault()}
                      onClick={()=>choose(p)}>{p.name} <small>{p.sku}</small></li>)}
                  </ul>
                </div>
                <button type="submit">Search</button>
                {[["category",category,categories],["fabric",fabric,fabrics]].map(([key,value,values])=>
                  <select key={key} aria-label={key==="category"?"Category":"Fabric"} value={value} onChange={e=>change({[key]:e.target.value})}>
                    <option value="">{key==="category"?"All categories":"All fabrics"}</option>
                    {[...new Set([...values,value])].filter(Boolean).map(v=><option key={v} value={v}>{v}</option>)}
                  </select>)}
              </form>
              {options.failed && <p role="status">Filters could not load. Search is still available.</p>}
              <div className="sw-active">
                {Object.entries({category,fabric,search}).map(([k,v])=>v&&<button type="button" key={k} aria-label={"Remove "+k+" "+v} onClick={()=>{if(k==="search")update("");change({[k]:""})}}>{v} ×</button>)}
                {(category||fabric||draft||search)&&<button type="button" onClick={reset}>Clear all</button>}
                <span role="status">{loading?"Loading…":result.failed?"":pagination.total+" "+(pagination.total===1?"product":"products")}</span>
              </div>
            </header>

            {/* Product Grid */}
            <section
              aria-label="Wholesale Products Grid"
              aria-live="polite"
              aria-busy={loading}
            >
              {loading ? (
                <ProductGridSkeleton count={12} />
              ) : result.failed ? (<div role="alert" className="sw-empty">Products could not load. <button type="button" onClick={()=>{setResult(null);setRetry(n=>n+1)}}>Try again</button></div>) : products.length === 0 ? (
                <div role="status" className="sw-empty sw-fade-in">
                  <div className="sw-empty__icon" aria-hidden="true">
                    <svg
                      width="26"
                      height="26"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    >
                      <circle cx="11" cy="11" r="7" />
                      <path d="M20 20l-3.5-3.5" />
                    </svg>
                  </div>
                  <p className="sw-heading sw-heading--lg mb-2">
                    No matching wholesale lots found
                  </p>
                  <p className="sw-muted text-sm mb-6">
                    Try a different search or remove a filter to see more
                    designs.
                  </p>
                  <button
                    type="button"
                    onClick={reset}
                    aria-label="Clear all product filters"
                    title="Clear Filters"
                    className="sw-btn sw-btn--outline"
                  >
                    Clear Filters
                  </button>
                </div>
              ) : (
                <div className="sw-grid sw-stagger">
                  {products.map((product) => (
                    <ShopProductCard key={product._id} product={product} />
                  ))}
                </div>
              )}
            </section>

            {/* Pagination */}
            {pagination.pages > 1 && (
              <nav
                aria-label="Wholesale Catalog Pagination"
                className="sw-pager"
              >
                {[...new Set([1,...pageNumbers,pagination.pages])].map(
                  (pg) => (
                    <button
                      type="button"
                      key={pg}
                      onClick={() => change({search,page:pg})}
                      aria-current={pg === page ? "page" : undefined}
                      aria-label={`Go to wholesale catalog page ${pg}`}
                      title={`Page ${pg}`}
                      className="sw-pager__btn"
                    >
                      {pg}
                    </button>
                  ),
                )}
              </nav>
            )}
          </div>
        </main>
      </div>
    </>
  );
}

export default function ProductsPage() {
  // Shop is hidden until NEXT_PUBLIC_ENABLE_SHOP=true (client/.env.local).
  if (!SHOP_ENABLED) redirect("/");

  return (
    <>
      {/* <Navbar /> */}
      <Suspense
        fallback={
          <div
            className="sw-page pt-32"
            aria-live="polite"
            aria-busy="true"
          >
            <div className="sw-container py-12">
              <ProductGridSkeleton count={12} />
            </div>
          </div>
        }
      >
        <ProductsContent />
      </Suspense>
      <Footer />
    </>
  );
}
