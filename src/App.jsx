import { useState, useEffect, useCallback, useMemo } from "react";
import { LayoutDashboard, BookText, Landmark, LogOut, Sun, Moon } from "lucide-react";
import { supabase, runQuery, friendlyError } from "./supabaseClient.js";
import { C, FONT_IMPORT, HEADING_FONT, RADIUS, todayISO, CURRENCY, applyTheme, getStoredTheme, storeTheme } from "./lib/theme.js";
import { useExchangeRates } from "./lib/exchangeRates.js";
import { TabButton } from "./components/ui.jsx";
import Login from "./components/Login.jsx";
import Resumen from "./components/Resumen.jsx";
import Diario from "./components/Diario.jsx";
import Cuentas from "./components/Cuentas.jsx";
import QuickAdd from "./components/QuickAdd.jsx";

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking, null = signed out
  const [view, setView] = useState("resumen");
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [accounts, setAccounts] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loadingData, setLoadingData] = useState(true);
  const [error, setError] = useState(null);
  const [displayCurrency, setDisplayCurrency] = useState(() => localStorage.getItem("display-currency") || CURRENCY);
  const [theme, setTheme] = useState(() => getStoredTheme() || "dark");
  const [quickMode, setQuickMode] = useState(() => new URLSearchParams(window.location.search).get("quick") === "1");
  const { convert, loading: ratesLoading, ratesDate, ratesStale } = useExchangeRates();

  // Orden elegido por el usuario (position); las que aún no tienen posición van al final, por fecha de creación.
  const orderedAccounts = useMemo(
    () =>
      [...accounts].sort((a, b) => {
        const pa = a.position ?? Number.MAX_SAFE_INTEGER;
        const pb = b.position ?? Number.MAX_SAFE_INTEGER;
        if (pa !== pb) return pa - pb;
        return (a.created_at || "").localeCompare(b.created_at || "");
      }),
    [accounts]
  );

  // Muta C/TYPE_COLOR para este render antes de que los componentes hijos lean sus colores.
  applyTheme(theme);

  useEffect(() => {
    localStorage.setItem("display-currency", displayCurrency);
  }, [displayCurrency]);

  useEffect(() => {
    storeTheme(theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", C.paper);
  }, [theme]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => listener.subscription.unsubscribe();
  }, []);

  // Al volver a la app (móvil que estaba en segundo plano, pestaña reabierta),
  // renueva la sesión para que el token no salga caducado en la primera petición.
  useEffect(() => {
    function refresh() {
      if (document.visibilityState !== "visible") return;
      supabase.auth.getSession().then(({ data }) => {
        if (data.session) setSession(data.session);
      });
    }
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const loadData = useCallback(async (userId) => {
    setLoadingData(true);
    const [{ data: accs, error: accErr }, { data: txs, error: txErr }] = await Promise.all([
      runQuery(() => supabase.from("accounts").select("*").eq("user_id", userId).order("created_at")),
      runQuery(() => supabase.from("transactions").select("*").eq("user_id", userId).order("created_at", { ascending: false })),
    ]);
    if (accErr || txErr) setError(friendlyError(accErr || txErr));
    else setError(null);
    setAccounts(accs || []);
    setTransactions(txs || []);
    setLoadingData(false);
  }, []);

  useEffect(() => {
    if (session?.user?.id) loadData(session.user.id);
  }, [session, loadData]);

  // Escucha cambios en tiempo real en "transactions" (p. ej. los que llegan desde el Atajo de iPhone)
  // para que aparezcan solos sin tener que recargar la página.
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId) return;

    const channel = supabase
      .channel(`transactions-${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "transactions", filter: `user_id=eq.${userId}` },
        (payload) => {
          if (payload.eventType === "INSERT") {
            setTransactions((prev) => (prev.some((t) => t.id === payload.new.id) ? prev : [payload.new, ...prev]));
            markRecent(payload.new.id);
          } else if (payload.eventType === "UPDATE") {
            setTransactions((prev) => prev.map((t) => (t.id === payload.new.id ? payload.new : t)));
          } else if (payload.eventType === "DELETE") {
            setTransactions((prev) => prev.filter((t) => t.id !== payload.old.id));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id]);

  // IDs de movimientos recién llegados (propios o por tiempo real) para animarlos un momento en el Diario.
  const [recentIds, setRecentIds] = useState(() => new Set());
  function markRecent(id) {
    setRecentIds((prev) => new Set(prev).add(id));
    setTimeout(() => {
      setRecentIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, 1400);
  }

  // Golpe de vibración al guardar. Safari/iOS no implementa esta API: ahí no hace nada (sin error).
  function hapticTick() {
    try {
      navigator.vibrate?.(15);
    } catch {
      // ignorar
    }
  }

  // Positivo = ingreso a la cuenta, negativo = gasto de la cuenta.
  function txEffect(tx, accountCurrency) {
    const sign = tx.type === "income" ? 1 : -1;
    return convert(tx.amount, tx.currency || "CHF", accountCurrency || "CHF") * sign;
  }

  async function applyBalanceAdjustments(adjustments) {
    for (const [accountId, delta] of Object.entries(adjustments)) {
      if (!delta) continue;
      const account = accounts.find((a) => a.id === accountId);
      if (!account) continue;
      await updateAccount(accountId, { balance: Number(account.balance) + delta });
    }
  }

  async function addTransaction(tx) {
    const { data, error: err } = await runQuery(() =>
      supabase.from("transactions").insert({ ...tx, user_id: session.user.id }).select().single()
    );
    if (err) {
      setError(friendlyError(err));
      return false;
    }
    setError(null);
    setTransactions((prev) => [data, ...prev]);
    markRecent(data.id);
    hapticTick();
    if (data.account_id) {
      const account = accounts.find((a) => a.id === data.account_id);
      if (account) await applyBalanceAdjustments({ [data.account_id]: txEffect(data, account.currency) });
    }
    return true;
  }

  async function updateTransaction(id, patch) {
    const old = transactions.find((t) => t.id === id);
    const { data, error: err } = await runQuery(() =>
      supabase.from("transactions").update(patch).eq("id", id).select().single()
    );
    if (err) {
      setError(friendlyError(err));
      return;
    }
    setError(null);
    setTransactions((prev) => prev.map((t) => (t.id === id ? data : t)));

    const adjustments = {};
    if (old?.account_id) {
      const account = accounts.find((a) => a.id === old.account_id);
      if (account) adjustments[old.account_id] = (adjustments[old.account_id] || 0) - txEffect(old, account.currency);
    }
    if (data.account_id) {
      const account = accounts.find((a) => a.id === data.account_id);
      if (account) adjustments[data.account_id] = (adjustments[data.account_id] || 0) + txEffect(data, account.currency);
    }
    await applyBalanceAdjustments(adjustments);
  }

  async function deleteTransaction(id) {
    const old = transactions.find((t) => t.id === id);
    const { error: err } = await runQuery(() => supabase.from("transactions").delete().eq("id", id));
    if (err) {
      setError(friendlyError(err));
      return;
    }
    setError(null);
    setTransactions((prev) => prev.filter((t) => t.id !== id));
    if (old?.account_id) {
      const account = accounts.find((a) => a.id === old.account_id);
      if (account) await applyBalanceAdjustments({ [old.account_id]: -txEffect(old, account.currency) });
    }
  }

  async function addAccount(acc) {
    const { data, error: err } = await runQuery(() =>
      supabase.from("accounts").insert({ ...acc, user_id: session.user.id }).select().single()
    );
    if (err) {
      setError(friendlyError(err));
      return;
    }
    setError(null);
    setAccounts((prev) => [...prev, data]);
  }

  async function updateAccount(id, patch) {
    const { data, error: err } = await runQuery(() =>
      supabase.from("accounts").update(patch).eq("id", id).select().single()
    );
    if (err) {
      setError(friendlyError(err));
      return;
    }
    setError(null);
    setAccounts((prev) => prev.map((a) => (a.id === id ? data : a)));
  }

  async function deleteAccount(id) {
    const { error: err } = await runQuery(() => supabase.from("accounts").delete().eq("id", id));
    if (err) {
      setError(friendlyError(err));
      return;
    }
    setError(null);
    setAccounts((prev) => prev.filter((a) => a.id !== id));
  }

  // Recibe los ids en el nuevo orden. Se aplica al momento en pantalla y luego se guarda
  // solo la posición de las cuentas que han cambiado (al mover una, normalmente son dos).
  async function reorderAccounts(orderedIds) {
    const newPos = new Map(orderedIds.map((id, i) => [id, i]));
    const changed = accounts.filter((a) => a.position !== newPos.get(a.id));
    if (changed.length === 0) return;
    setAccounts((prev) => prev.map((a) => (newPos.has(a.id) ? { ...a, position: newPos.get(a.id) } : a)));
    const results = await Promise.all(
      changed.map((a) => runQuery(() => supabase.from("accounts").update({ position: newPos.get(a.id) }).eq("id", a.id)))
    );
    const failed = results.find((r) => r.error);
    if (failed) {
      setError(friendlyError(failed.error));
      loadData(session.user.id); // vuelve al orden que de verdad está guardado
      return;
    }
    setError(null);
  }

  if (session === undefined) {
    return (
      <div style={{ minHeight: "100vh", background: C.paper, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <style>{FONT_IMPORT}</style>
        <p style={{ fontFamily: "'IBM Plex Sans', sans-serif", color: C.inkSoft, fontSize: 13 }}>Abriendo el libro…</p>
      </div>
    );
  }

  if (!session) return <Login />;

  if (quickMode) {
    return (
      <QuickAdd
        accounts={orderedAccounts}
        transactions={transactions}
        addTransaction={addTransaction}
        onExit={() => {
          window.history.replaceState({}, "", window.location.pathname);
          setQuickMode(false);
        }}
      />
    );
  }

  return (
    <div className="ledger-shell" style={{ minHeight: "100vh", background: C.paper, display: "flex", fontFamily: "'IBM Plex Sans', sans-serif" }}>
      <style>{`
        ${FONT_IMPORT}
        * { box-sizing: border-box; }
        html { color-scheme: ${theme}; }
        html, body, #root { height: 100%; margin: 0; }
        body { background: ${C.paper}; }
        input:focus, select:focus, button:focus-visible { outline: 2px solid ${C.gold}; outline-offset: 1px; }
        .ledger-mobile-topbar, .ledger-mobile-bottomnav { display: none; }
        @media (max-width: 720px) {
          .ledger-nav { display: none !important; }
          .ledger-mobile-topbar { display: flex !important; }
          .ledger-mobile-bottomnav { display: flex !important; }
          .ledger-main { padding: 16px 14px calc(84px + env(safe-area-inset-bottom)) !important; }
        }
      `}</style>

      <nav
        className="ledger-nav"
        style={{ width: 210, flexShrink: 0, background: C.card, paddingTop: 18, paddingBottom: 12, display: "flex", flexDirection: "column", gap: 2 }}
      >
        <div style={{ padding: "0 16px 16px" }}>
          <div style={{ fontFamily: HEADING_FONT, fontWeight: 600, fontSize: 17, color: C.ink }}>Cuentas</div>
          <div style={{ fontSize: 10.5, color: C.inkSoft, marginTop: 2 }}>{session.user.email}</div>
        </div>
        <TabButton active={view === "resumen"} onClick={() => setView("resumen")} icon={LayoutDashboard} label="Resumen" hint="Cuenta de explotación" />
        <TabButton active={view === "diario"} onClick={() => setView("diario")} icon={BookText} label="Diario" hint="Todos los movimientos" />
        <TabButton active={view === "cuentas"} onClick={() => setView("cuentas")} icon={Landmark} label="Cuentas" hint="Saldos bancarios" />
        <button
          onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          style={{
            marginTop: "auto",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "11px 14px",
            margin: "0 10px",
            border: "none",
            borderRadius: RADIUS.field,
            background: "transparent",
            color: C.inkSoft,
            cursor: "pointer",
            fontFamily: "'IBM Plex Sans', sans-serif",
            fontSize: 12.5,
          }}
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />} {theme === "dark" ? "Modo claro" : "Modo oscuro"}
        </button>
        <button
          onClick={() => supabase.auth.signOut()}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "11px 14px",
            margin: "0 10px",
            border: "none",
            borderRadius: RADIUS.field,
            background: "transparent",
            color: C.inkSoft,
            cursor: "pointer",
            fontFamily: "'IBM Plex Sans', sans-serif",
            fontSize: 12.5,
          }}
        >
          <LogOut size={15} /> Cerrar sesión
        </button>
      </nav>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <div
          className="ledger-mobile-topbar"
          style={{
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            paddingTop: "calc(12px + env(safe-area-inset-top))",
            background: C.card,
          }}
        >
          <div>
            <div style={{ fontFamily: HEADING_FONT, fontWeight: 600, fontSize: 16, color: C.ink }}>Cuentas</div>
            <div style={{ fontSize: 10, color: C.inkSoft, marginTop: 1 }}>{session.user.email}</div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              title={theme === "dark" ? "Modo claro" : "Modo oscuro"}
              style={{
                border: "none",
                background: C.paperDeep,
                color: C.inkSoft,
                borderRadius: RADIUS.field,
                padding: 9,
                cursor: "pointer",
                display: "inline-flex",
              }}
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button
              onClick={() => supabase.auth.signOut()}
              title="Cerrar sesión"
              style={{
                border: "none",
                background: C.paperDeep,
                color: C.inkSoft,
                borderRadius: RADIUS.field,
                padding: 9,
                cursor: "pointer",
                display: "inline-flex",
              }}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>

        <main className="ledger-main" style={{ flex: 1, padding: "26px 30px 40px", minWidth: 0 }}>
        {error && (
          <div
            style={{
              marginBottom: 16,
              padding: "12px 16px",
              borderRadius: RADIUS.field,
              background: C.expenseSoft,
              color: C.expense,
              fontSize: 12.5,
              fontWeight: 600,
            }}
          >
            {error}
          </div>
        )}
        {loadingData ? (
          <p style={{ color: C.inkSoft, fontSize: 13 }}>Abriendo el libro…</p>
        ) : view === "resumen" ? (
          <Resumen
            transactions={transactions}
            accounts={orderedAccounts}
            month={month}
            setMonth={setMonth}
            displayCurrency={displayCurrency}
            setDisplayCurrency={setDisplayCurrency}
            convert={convert}
            ratesLoading={ratesLoading}
            ratesDate={ratesDate}
            ratesStale={ratesStale}
          />
        ) : view === "diario" ? (
          <Diario
            transactions={transactions}
            accounts={orderedAccounts}
            addTransaction={addTransaction}
            updateTransaction={updateTransaction}
            deleteTransaction={deleteTransaction}
            month={month}
            setMonth={setMonth}
            displayCurrency={displayCurrency}
            setDisplayCurrency={setDisplayCurrency}
            convert={convert}
            ratesLoading={ratesLoading}
            ratesDate={ratesDate}
            ratesStale={ratesStale}
            recentIds={recentIds}
          />
        ) : (
          <Cuentas
            accounts={orderedAccounts}
            addAccount={addAccount}
            updateAccount={updateAccount}
            deleteAccount={deleteAccount}
            reorderAccounts={reorderAccounts}
            displayCurrency={displayCurrency}
            setDisplayCurrency={setDisplayCurrency}
            convert={convert}
            ratesLoading={ratesLoading}
            ratesDate={ratesDate}
            ratesStale={ratesStale}
          />
        )}
        </main>

        <nav
          className="ledger-mobile-bottomnav"
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            background: C.card,
            paddingBottom: "env(safe-area-inset-bottom)",
            zIndex: 10,
          }}
        >
          {[
            { key: "resumen", icon: LayoutDashboard, label: "Resumen" },
            { key: "diario", icon: BookText, label: "Diario" },
            { key: "cuentas", icon: Landmark, label: "Cuentas" },
          ].map(({ key, icon: Icon, label }) => (
            <button
              key={key}
              onClick={() => setView(key)}
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 3,
                padding: "10px 4px 8px",
                border: "none",
                background: "transparent",
                cursor: "pointer",
                fontFamily: "'IBM Plex Sans', sans-serif",
              }}
            >
              <Icon size={20} color={view === key ? C.gold : C.inkSoft} />
              <span style={{ fontSize: 10.5, fontWeight: 600, color: view === key ? C.ink : C.inkSoft }}>{label}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
