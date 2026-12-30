import { useCallback, useEffect, useState } from "react";

const CACHE_KEY = "fx-rates-chf";
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 horas

// Devuelve lo último guardado aunque esté caducado; `fresh` dice si aún vale sin volver a pedirlo.
function readCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (cached?.rates) return { rates: cached.rates, date: cached.date || null, fresh: Date.now() - cached.at < CACHE_TTL };
  } catch {
    // ignore
  }
  return null;
}

// rates[X] = cuántas unidades de X equivalen a 1 CHF.
// Son los tipos de referencia del BCE (vía frankfurter.dev), que se publican una vez por día laborable.
export function useExchangeRates() {
  const [state, setState] = useState(() => {
    const cached = readCache();
    return {
      rates: cached?.rates || { CHF: 1, EUR: 1, USD: 1 },
      date: cached?.date || null, // fecha de los tipos; null = nunca se han podido obtener
      stale: false, // true = no se pudo actualizar y se usan los últimos guardados
      loading: !cached?.fresh,
    };
  });

  useEffect(() => {
    const cached = readCache();
    if (cached?.fresh) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("https://api.frankfurter.dev/v1/latest?from=CHF&to=EUR,USD");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const rates = { CHF: 1, EUR: data.rates.EUR, USD: data.rates.USD };
        if (!cancelled) setState({ rates, date: data.date, stale: false, loading: false });
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), date: data.date, rates }));
        } catch {
          // ignore
        }
      } catch (e) {
        console.warn("No se pudieron actualizar los tipos de cambio", e);
        if (!cancelled) setState((s) => ({ ...s, stale: Boolean(cached), loading: false }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const { rates } = state;
  const convert = useCallback(
    (amount, from, to) => {
      const n = Number(amount) || 0;
      if (from === to) return n;
      const chf = n / (rates[from] || 1);
      return chf * (rates[to] || 1);
    },
    [rates]
  );

  return { rates, convert, loading: state.loading, ratesDate: state.date, ratesStale: state.stale };
}
