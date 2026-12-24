// Clinic SaaS setup, Razorpay annual checkout, payment history, and practitioner seat UI.
// Rendered only for Firebase-authenticated users (never in device-only mode).
import { useCallback, useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { Building2, CreditCard, Plus, Trash2 } from "lucide-react";
import { call } from "./firebase";

type ClinicSummary = {
  id: string;
  name: string;
  planStatus: "active" | "inactive" | string;
  validUntil: string;
  createdAt: string;
};

type ClinicMember = {
  uid: string;
  role: "clinic_admin" | "practitioner" | string;
};

type ClinicPayment = {
  orderId: string;
  amountPaise: number;
  currency: string;
  status: string;
  paymentId: string | null;
  createdAt: string;
};

type ClinicOverview = {
  clinic: ClinicSummary | null;
  role?: "clinic_admin" | "practitioner" | string;
  members?: ClinicMember[];
  payments?: ClinicPayment[];
  paymentsNextCursor?: string | null;
};

type CreatedOrder = {
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string;
  clinicName: string;
};

type RazorpaySuccess = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

type RazorpayInstance = {
  open: () => void;
  on: (event: "payment.failed", handler: () => void) => void;
};

declare global {
  interface Window {
    Razorpay?: new (options: {
      key: string;
      amount: number;
      currency: string;
      name: string;
      description: string;
      order_id: string;
      handler: (response: RazorpaySuccess) => void;
      modal?: { ondismiss?: () => void };
    }) => RazorpayInstance;
  }
}

let checkoutScript: Promise<void> | undefined;

// Load Razorpay's Checkout script only when the clinic admin starts a payment so normal
// navigation does not pull third-party checkout code or fail offline.
function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (!checkoutScript) {
    checkoutScript = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.onload = () => {
        if (window.Razorpay) resolve();
        else {
          checkoutScript = undefined;
          reject(new Error("Razorpay Checkout failed to initialize."));
        }
      };
      script.onerror = () => {
        checkoutScript = undefined;
        reject(new Error("Unable to load Razorpay Checkout."));
      };
      document.head.appendChild(script);
    });
  }
  return checkoutScript;
}

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

const formatAmount = (amountPaise: number, currency: string) =>
  currency === "INR"
    ? "₹" + (amountPaise / 100).toLocaleString("en-IN")
    : `${(amountPaise / 100).toFixed(2)} ${currency}`;

export default function ClinicBilling({
  user,
  busy,
  run,
  setNotice,
  onRoleRefresh,
}: {
  user: User;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  setNotice: (text: string) => void;
  onRoleRefresh: () => Promise<void>;
}) {
  const [overview, setOverview] = useState<ClinicOverview>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [clinicName, setClinicName] = useState("");
  const [memberUid, setMemberUid] = useState("");
  const [checkoutError, setCheckoutError] = useState("");

  const refresh = useCallback(async () => {
    setLoadError("");
    const data = await call<ClinicOverview>("getClinicOverview");
    setOverview(data);
  }, []);

  const loadMorePayments = useCallback(async () => {
    const cursor = overview?.paymentsNextCursor;
    if (!cursor) return;
    const more = await call<ClinicOverview>("getClinicOverview", {
      paymentsCursor: cursor,
    });
    setOverview((prev) =>
      prev
        ? {
            ...prev,
            payments: [...(prev.payments ?? []), ...(more.payments ?? [])],
            paymentsNextCursor: more.paymentsNextCursor ?? null,
          }
        : more,
    );
  }, [overview?.paymentsNextCursor]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    call<ClinicOverview>("getClinicOverview")
      .then((data) => {
        if (active) setOverview(data);
      })
      .catch((e) => {
        if (active)
          setLoadError(
            e instanceof Error ? e.message : "Unable to load clinic details.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user.uid]);

  if (loading) {
    return (
      <section className="card" role="status">
        Loading clinic details…
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="card">
        <div className="alert error" role="alert">
          {loadError}
        </div>
        <button
          type="button"
          className="button secondary"
          disabled={busy}
          onClick={() => void run(refresh)}
        >
          Retry
        </button>
      </section>
    );
  }

  const clinic = overview?.clinic;
  if (!clinic) {
    return (
      <section className="card">
        <div className="card-head">
          <span className="stat-icon mint">
            <Building2 />
          </span>
          <div>
            <h3>Create your clinic</h3>
            <p>
              Set up a clinic workspace to manage practitioners and your annual
              plan.
            </p>
          </div>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = clinicName.trim();
            if (!trimmed) return;
            void run(async () => {
              await call("createClinic", { name: trimmed });
              // Refresh the Auth token so the newly merged practitioner claim takes effect immediately.
              await onRoleRefresh();
              await refresh();
              setClinicName("");
              setNotice("Clinic created.");
            });
          }}
        >
          <label className="field">
            Clinic name
            <input
              name="clinicName"
              required
              minLength={2}
              maxLength={100}
              disabled={busy}
              value={clinicName}
              onChange={(e) => setClinicName(e.target.value)}
              placeholder="e.g. Ayur Care Clinic"
            />
          </label>
          <button type="submit" className="button" disabled={busy}>
            Create clinic
            <Plus size={16} />
          </button>
        </form>
      </section>
    );
  }

  const active =
    clinic.planStatus === "active" &&
    Boolean(clinic.validUntil) &&
    Date.parse(clinic.validUntil) > Date.now();

  if (overview?.role !== "clinic_admin") {
    return (
      <section className="card">
        <span className="tag">{active ? "ACTIVE" : "INACTIVE"}</span>
        <h3>{clinic.name}</h3>
        <p>
          Plan status: <strong>{active ? "active" : "inactive"}</strong>
          {clinic.validUntil
            ? ` · Valid until ${formatDate(clinic.validUntil)}`
            : ""}
        </p>
        <p>
          Ask your clinic admin to manage billing or practitioner seats.
        </p>
      </section>
    );
  }

  const members = overview.members ?? [];
  const practitioners = members.filter((m) => m.role === "practitioner");
  const payments = overview.payments ?? [];

  // Step 1-3 of checkout: ask the server for a fresh ₹5,999 order and public test key ID,
  // open Razorpay Checkout, then send the signed payment callback to verifyClinicPayment
  // so only the server (never the browser callback alone) activates the clinic plan.
  function startCheckout() {
    setCheckoutError("");
    void run(async () => {
      const order = await call<CreatedOrder>("createClinicOrder");
      await loadRazorpayCheckout();
      const RazorpayCtor = window.Razorpay;
      if (!RazorpayCtor)
        throw new Error("Razorpay Checkout is unavailable.");

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let failedInModal = false;
        const instance = new RazorpayCtor({
          key: order.keyId,
          amount: order.amountPaise,
          currency: order.currency,
          name: order.clinicName,
          description: "Annual clinic plan (365 days · test mode)",
          order_id: order.orderId,
          handler: (response) => {
            settled = true;
            setCheckoutError("");
            void (async () => {
              try {
                // Server checks HMAC signature + Razorpay capture status before activating.
                await call("verifyClinicPayment", {
                  orderId: response.razorpay_order_id,
                  paymentId: response.razorpay_payment_id,
                  signature: response.razorpay_signature,
                });
                await refresh();
                setNotice("Clinic plan activated for 365 days.");
                resolve();
              } catch (err) {
                reject(
                  err instanceof Error
                    ? err
                    : new Error("Payment verification failed."),
                );
              }
            })();
          },
          modal: {
            ondismiss: () => {
              if (settled) return;
              settled = true;
              void refresh().catch(() => {});
              reject(
                new Error(
                  failedInModal
                    ? "Payment failed. Your clinic plan was not changed."
                    : "Checkout was closed before completing payment.",
                ),
              );
            },
          },
        });
        instance.on("payment.failed", () => {
          failedInModal = true;
          setCheckoutError(
            "Payment failed in Checkout. You can retry inside Checkout or close it to return.",
          );
        });
        instance.open();
      });
    });
  }

  return (
    <div className="dashboard-grid">
      <div>
        <section className="card">
          <div className="card-head">
            <div>
              <span className="tag">{active ? "ACTIVE" : "INACTIVE"}</span>
              <h3>{clinic.name}</h3>
              <p>
                Plan status: <strong>{active ? "active" : "inactive"}</strong>
                {clinic.validUntil
                  ? ` · Expires ${formatDate(clinic.validUntil)}`
                  : " · No active plan"}
              </p>
            </div>
          </div>
          {checkoutError && (
            <div className="alert error" role="alert">
              {checkoutError}
            </div>
          )}
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={startCheckout}
          >
            <CreditCard size={16} />
            {active ? "Renew +365 days" : "Pay 5,999 per year (test)"}
          </button>
        </section>

        <section className="card spaced">
          <h3>Payment history</h3>
          {!payments.length ? (
            <p>No payment orders recorded yet.</p>
          ) : (
            <>
              <div className="matrix-scroll" tabIndex={0}>
                <table className="clinic-table">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Order ID</th>
                      <th scope="col">Amount</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.orderId}>
                        <td>{formatDate(p.createdAt)}</td>
                        <td className="uid">{p.orderId}</td>
                        <td>{formatAmount(p.amountPaise, p.currency)}</td>
                        <td>{p.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {overview.paymentsNextCursor && (
                <div className="spaced">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    onClick={() => void run(loadMorePayments)}
                  >
                    Load more payments
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <section className="card">
        <h3>Practitioners ({practitioners.length} / 10)</h3>
        <p>
          Add practitioners by their User ID. Practitioners must sign out and
          back in after being added or removed to refresh their permissions.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const target = memberUid.trim();
            if (!target) return;
            void run(async () => {
              await call("manageClinicMember", { action: "add", uid: target });
              await refresh();
              setMemberUid("");
              setNotice(
                "Practitioner added. Ask them to sign out and back in.",
              );
            });
          }}
        >
          <label className="field">
            Practitioner User ID
            <input
              name="memberUid"
              required
              maxLength={128}
              disabled={busy || practitioners.length >= 10}
              value={memberUid}
              onChange={(e) => setMemberUid(e.target.value)}
              placeholder="Paste user ID from Profile & settings"
            />
          </label>
          <button
            type="submit"
            className="button secondary"
            disabled={busy || practitioners.length >= 10}
          >
            <Plus size={16} />
            Add practitioner
          </button>
        </form>
        <div className="clinic-members spaced">
          {members.map((m) => (
            <div className="clinic-row" key={m.uid}>
              <div>
                <span className="uid">{m.uid}</span>
                <span className="tag">
                  {m.role === "clinic_admin" ? "ADMIN" : "PRACTITIONER"}
                </span>
              </div>
              {m.role === "practitioner" && (
                <button
                  type="button"
                  className="danger-button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await call("manageClinicMember", {
                        action: "remove",
                        uid: m.uid,
                      });
                      await refresh();
                      setNotice(
                        "Practitioner removed. They should sign out and back in.",
                      );
                    })
                  }
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
