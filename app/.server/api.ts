// HTTP surface outside page rendering: POST /api/<action> (all mutations), uploads, the Stripe webhook,
// file serving, CSV exports and housekeeping. Every action is validated with zod and authorised on the server.
import { z } from "zod";
import { parseGbp } from "~/shared/format";
import * as admin from "./admin";
import * as auth from "./auth";
import * as bookings from "./bookings";
import * as comms from "./comms";
import { AppError, can, requireUser, run, type Capability, type Ctx } from "./core";
import { deliverNotificationEmails } from "./email";
import * as orders from "./orders";
import * as payments from "./payments";
import * as providers from "./providers";
import * as retail from "./retail";
import { handleUpload, purgeOrphanUploads, serveFile } from "./uploads";

// Field helpers. Forms post strings, so numbers and booleans are coerced here.
const empty = (v: unknown) => v == null || (typeof v === "string" && v.trim() === "");
const s = (max = 200) => z.string({ error: "Required." }).trim().min(1, "Required.").max(max, `At most ${max} characters.`);
const so = (max = 200) => z.preprocess((v) => (empty(v) ? null : v), z.string().trim().max(max, `At most ${max} characters.`).nullable()).default(null);
const bool = z.preprocess((v) => v === true || v === "on" || v === "true" || v === "1" || v === 1, z.boolean());
// An empty value is never silently read as 0.
const int = (min: number, max: number) => z.preprocess((v) => (empty(v) ? undefined : v), z.coerce.number({ error: "Enter a number." }).int().min(min).max(max));
const into = (min: number, max: number) => z.preprocess((v) => (empty(v) ? null : v), z.coerce.number().int().min(min).max(max).nullable()).default(null);
const gbp = z.any().refine((v) => parseGbp(v) != null, "Enter an amount in pounds, e.g. 12.50").transform((v) => parseGbp(v)!);
const gbpo = z.any().refine((v) => empty(v) || parseGbp(v) != null, "Enter an amount in pounds, e.g. 12.50").transform((v) => (empty(v) ? null : parseGbp(v))).default(null);
const id = z.string({ error: "Required." }).min(2).max(80);
const ido = so(80);
const email = z.string({ error: "Required." }).trim().toLowerCase().email("Enter a valid email address.").max(200);
const password = z.string({ error: "Required." }).min(1, "Required.").max(200);
const phone = z.string({ error: "Required." }).trim().regex(/^[0-9+() -]{7,20}$/, "Enter a valid phone number.");
const phoneo = z.preprocess((v) => (empty(v) ? null : v), phone.nullable()).default(null);
const keys = z.array(z.string().max(200)).max(10).default([]);
const reason = s(500);
const dateo = z.preprocess((v) => (empty(v) ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date picker.").nullable()).default(null);
const pageNo = into(1, 10000);

type Access = "public" | "user" | "provider" | "driver" | Capability;
interface ActionDef { access: Access; schema: z.ZodType; run: (ctx: Ctx, input: never, request: Request) => Promise<unknown> }
const actions = new Map<string, ActionDef>();
function def<S extends z.ZodType>(name: string, access: Access, schema: S, fn: (ctx: Ctx, input: z.output<S>, request: Request) => Promise<unknown>) {
  actions.set(name, { access, schema, run: fn as ActionDef["run"] });
}
const none = z.object({});

// Accounts
def("auth.register", "public", z.object({ email, password, name: s(100), phone: phoneo, account_type: z.enum(["individual", "business"]).default("individual"), business_name: so(120) }), (ctx, i, req) => auth.register(ctx, req, i));
def("auth.login", "public", z.object({ email, password }), (ctx, i, req) => auth.login(ctx, req, i));
def("auth.logout", "public", none, (ctx, _i, req) => auth.logout(ctx, req));
def("auth.forgot", "public", z.object({ email }), (ctx, i) => auth.requestPasswordReset(ctx, i));
def("auth.reset", "public", z.object({ token: s(200), password }), (ctx, i, req) => auth.resetPassword(ctx, req, i));
def("auth.bootstrap", "public", z.object({ token: s(200), name: s(100), password }), (ctx, i, req) => auth.completeBootstrap(ctx, req, i));
def("auth.password", "user", z.object({ current: password, password }), (ctx, i, req) => auth.changePassword(ctx, req, i));
def("auth.resendVerification", "user", none, (ctx) => auth.resendVerification(ctx));
def("auth.signOutEverywhere", "user", none, (ctx, _i, req) => auth.revokeOtherSessions(ctx, req));
def("profile.update", "user", z.object({ name: s(100), phone: phoneo, account_type: z.enum(["individual", "business"]), business_name: so(120) }), (ctx, i) => auth.updateProfile(ctx, i));
def("address.save", "user", z.object({ id: ido, label: so(40), line1: s(120), line2: so(120), city: s(80), postcode: s(10), notes: so(300) }), (ctx, i) => comms.saveAddress(ctx, i));
def("address.delete", "user", z.object({ id }), (ctx, i) => comms.deleteAddress(ctx, i));
def("notifications.read", "user", z.object({ id: ido }), (ctx, i) => comms.markNotificationsRead(ctx, i));
def("message.send", "user", z.object({ type: z.enum(["booking", "order", "case", "request"]), id, body: s(2000) }), (ctx, i) => comms.sendMessage(ctx, i));
def("payment.sync", "user", z.object({ payment_id: id }), (ctx, i) => payments.syncPayment(ctx, i.payment_id));

// Support and custom requests
def("support.create", "public", z.object({ subject: s(150), message: s(4000), entity_type: z.preprocess((v) => (empty(v) ? null : v), z.enum(["booking", "order"]).nullable()).default(null), entity_id: ido, contact_name: so(100), contact_email: z.preprocess((v) => (empty(v) ? null : v), email.nullable()).default(null) }), (ctx, i) => comms.createCase(ctx, i));
def("support.update", "support", z.object({ id, action: z.enum(["assign_me", "unassign", "assign_to", "resolve", "reopen"]), resolution: so(2000), assign_to: ido }), (ctx, i) => comms.staffUpdateCase(ctx, i));
def("request.create", "user", z.object({ kind: z.enum(["service", "product", "other"]), title: s(150), description: s(4000), postcode: so(10), attachment_keys: keys }), (ctx, i) => comms.createRequest(ctx, i));
def("request.decide", "requests", z.object({ id, status: z.enum(["info_requested", "approved", "declined"]), note: s(2000) }), (ctx, i) => comms.staffDecideRequest(ctx, i));

// Providers
const providerFields = { type: z.enum(["individual", "company"]), display_name: s(80), legal_name: s(120), company_number: so(20), bio: so(1500), phone, business_address: s(250), base_postcode: s(10), uk_wide: bool, areas: so(600), category_ids: z.array(id).max(30).default([]) };
def("provider.apply", "user", z.object(providerFields), (ctx, i) => providers.applyProvider(ctx, i));
def("provider.requestCategory", "user", z.object({ category_id: id }), (ctx, i) => providers.requestCategory(ctx, i));
def("document.add", "user", z.object({ context: z.enum(["provider", "driver"]), kind: s(40), upload_key: s(200), expires_on: dateo }), (ctx, i) => providers.addDocument(ctx, i));
def("document.remove", "user", z.object({ id }), (ctx, i) => providers.removeDocument(ctx, i));
def("provider.profile", "user", z.object({ display_name: s(80), bio: so(1500), phone, business_address: s(250), base_postcode: s(10), uk_wide: bool, areas: so(600), avatar_key: so(200) }), (ctx, i) => providers.updateProviderProfile(ctx, i));
def("provider.avatar.remove", "user", none, (ctx) => providers.removeProviderAvatar(ctx));
def("provider.flags", "provider", z.object({ online: bool }), (ctx, i) => providers.setProviderFlags(ctx, i));
def("provider.availability", "provider", z.object({ hours: z.array(z.object({ weekday: int(0, 6), start: s(5), end: s(5) })).max(21) }), (ctx, i) => providers.saveAvailability(ctx, i));
def("provider.block.add", "provider", z.object({ start_at: int(0, 4e12), end_at: int(0, 4e12), note: so(200) }), (ctx, i) => providers.addBlock(ctx, i));
def("provider.block.remove", "provider", z.object({ id }), (ctx, i) => providers.removeBlock(ctx, i));
def("listing.save", "provider", z.object({
  id: ido, category_id: id, title: s(100), description: s(3000), pricing_type: z.enum(["fixed", "hourly", "quote"]), price_gbp: gbpo, min_hours: z.preprocess((v) => (empty(v) ? null : v), z.coerce.number().min(0.5).max(24).nullable()).default(null),
  duration_minutes: int(15, 1440).default(60), urgent_available: bool, urgent_price_gbp: gbpo, image_key: so(200),
}), (ctx, i) => providers.saveListing(ctx, { ...i, price_pence: i.price_gbp, urgent_price_pence: i.urgent_price_gbp, min_minutes: i.min_hours == null ? null : Math.round(i.min_hours * 60) }));
def("listing.publish", "provider", z.object({ id, publish: bool }), (ctx, i) => providers.setListingPublished(ctx, i));
def("listing.archive", "provider", z.object({ id }), (ctx, i) => providers.setListingArchived(ctx, { id: i.id, archive: true }));
def("listing.restore", "provider", z.object({ id }), (ctx, i) => providers.setListingArchived(ctx, { id: i.id, archive: false }));
def("listing.photo.remove", "provider", z.object({ id }), (ctx, i) => providers.removeListingPhoto(ctx, i));
def("stripe.onboard", "provider", none, (ctx) => payments.connectOnboard(ctx));
def("stripe.refresh", "provider", none, (ctx) => payments.connectRefresh(ctx));
def("stripe.dashboard", "provider", none, (ctx) => payments.connectDashboard(ctx));

// Bookings
// Every confirmation or quote carries the provider's own statement that they are free, and how soon they can attend.
const availability = { available: bool.default(false), arrival_minutes: into(5, 1440) };
const bookingRequest = z.object({
  category_id: id, basis: z.preprocess((v) => (empty(v) ? null : v), z.enum(["fixed", "hourly", "quote"]).nullable()).default(null), max_price_gbp: gbpo,
  timing: z.enum(["asap", "scheduled"]), urgent: bool, date: dateo, time: so(5), hours_x2: into(1, 48), address_id: id, description: s(3000), photo_keys: keys, consent: bool,
});
const toBooking = (i: z.output<typeof bookingRequest>) => ({ ...i, max_price_pence: i.max_price_gbp });
def("booking.preview", "user", bookingRequest.extend({ description: so(3000) }), (ctx, i) => bookings.previewMatch(ctx, { ...toBooking({ ...i, description: i.description ?? "" }) }));
def("booking.create", "user", bookingRequest, (ctx, i) => bookings.createBooking(ctx, toBooking(i)));
def("booking.offer", "provider", z.object({ offer_id: id, accept: bool, ...availability }), (ctx, i) => bookings.respondOffer(ctx, i));
def("booking.revision.propose", "provider", z.object({ booking_id: id, labour_gbp: gbp, materials_gbp: gbpo, note: so(1000), duration_minutes: into(15, 1440), ...availability }), (ctx, i) => bookings.proposeRevision(ctx, { ...i, labour_pence: i.labour_gbp, materials_pence: i.materials_gbp ?? 0 }));
def("booking.revision.respond", "user", z.object({ revision_id: id, accept: bool }), (ctx, i) => bookings.respondRevision(ctx, i));
def("booking.pay", "user", z.object({ booking_id: id, tip_gbp: gbpo }), (ctx, i) => bookings.payBooking(ctx, { booking_id: i.booking_id, tip_pence: i.tip_gbp }));
def("booking.progress", "provider", z.object({ booking_id: id, to: z.enum(["en_route", "in_progress", "completed"]), note: so(500), evidence_keys: keys }), (ctx, i) => bookings.progressBooking(ctx, i));
def("booking.confirm", "user", z.object({ booking_id: id }), (ctx, i) => bookings.confirmCompletion(ctx, i));
def("booking.cancel", "user", z.object({ booking_id: id, reason }), (ctx, i) => bookings.cancelBooking(ctx, i));
def("booking.dispute", "user", z.object({ booking_id: id, reason: s(2000) }), (ctx, i) => bookings.disputeBooking(ctx, i));
def("booking.replacement", "user", z.object({ booking_id: id, approve: z.boolean() }), (ctx, i) => bookings.decideReplacement(ctx, i));
def("booking.rematch", "user", z.object({ booking_id: id, max_price_gbp: gbpo }), (ctx, i) => bookings.rematchBooking(ctx, { booking_id: i.booking_id, max_price_pence: i.max_price_gbp }));
def("booking.review", "user", z.object({ booking_id: id, rating: int(1, 5), body: so(2000) }), (ctx, i) => bookings.reviewBooking(ctx, i));
def("review.report", "user", z.object({ review_id: id, reason: s(500) }), (ctx, i) => bookings.reportReview(ctx, i));

// Shopping
def("cart.set", "user", z.object({ variant_id: id, qty: int(0, 99), add: bool.optional() }), (ctx, i) => retail.setCartItem(ctx, i));
def("order.place", "user", z.object({ branch_id: id, address_id: id, slot: s(80), substitution_pref: z.enum(["ask", "refund"]), consent: bool, expected_total_pence: int(0, 1e9) }), (ctx, i) => {
  const [slot_date, slot_id] = i.slot.split("|");
  return orders.placeOrder(ctx, { ...i, slot_date: slot_date ?? "", slot_id: slot_id ?? "" });
});
def("order.pay", "user", z.object({ order_id: id }), (ctx, i) => orders.payOrder(ctx, i));
def("order.cancel", "user", z.object({ order_id: id, reason }), (ctx, i) => orders.cancelOrder(ctx, i));
def("order.substitution", "user", z.object({ substitution_id: id, approve: bool }), (ctx, i) => orders.decideSubstitution(ctx, i));

// Shoppers / drivers
def("driver.apply", "user", z.object({ legal_name: s(120), phone, base_postcode: s(10), vehicle: so(80), areas: so(600) }), (ctx, i) => orders.applyDriver(ctx, i));
def("driver.profile", "user", z.object({ phone, base_postcode: s(10), vehicle: so(80), areas: so(600) }), (ctx, i) => orders.updateDriverProfile(ctx, i));
def("driver.available", "driver", z.object({ available: bool }), (ctx, i) => orders.setDriverAvailable(ctx, i));
def("driver.accept", "driver", z.object({ order_id: id }), (ctx, i) => orders.driverAccept(ctx, i));
def("driver.decline", "driver", z.object({ order_id: id }), (ctx, i) => orders.driverDecline(ctx, i));
def("driver.start", "driver", z.object({ order_id: id }), (ctx, i) => orders.startShopping(ctx, i));
def("driver.itemFound", "driver", z.object({ item_id: id, unit_cost_gbp: gbpo }), (ctx, i) => orders.itemFound(ctx, { item_id: i.item_id, unit_cost_pence: i.unit_cost_gbp }));
def("driver.itemUnavailable", "driver", z.object({ item_id: id }), (ctx, i) => orders.itemUnavailable(ctx, i));
def("driver.substitute", "driver", z.object({ item_id: id, name: s(120), variant_label: so(60), qty: int(1, 99), unit_cost_gbp: gbp, image_key: so(200), note: so(300) }), (ctx, i) => orders.proposeSubstitution(ctx, { ...i, unit_cost_pence: i.unit_cost_gbp }));
def("driver.purchased", "driver", z.object({ order_id: id, receipt_gbp: gbpo, receipt_key: so(200) }), (ctx, i) => orders.markPurchased(ctx, { order_id: i.order_id, receipt_pence: i.receipt_gbp ?? 0, receipt_key: i.receipt_key }));
def("driver.enRoute", "driver", z.object({ order_id: id }), (ctx, i) => orders.markEnRoute(ctx, i));
def("driver.delivered", "driver", z.object({ order_id: id, proof_key: so(200), note: so(300) }), (ctx, i) => orders.markDelivered(ctx, i));
const coords = { type: z.enum(["booking", "order"]), id };
def("location.update", "user", z.object({ ...coords, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000).nullable().default(null) }), (ctx, i) => comms.updateLocation(ctx, i));
def("location.stop", "user", z.object(coords), (ctx, i) => comms.stopLocation(ctx, i));

// Staff
const reviewAction = z.enum(["approve", "reject", "suspend", "reinstate"]);
def("admin.user.status", "users.manage", z.object({ user_id: id, status: z.enum(["active", "suspended"]), reason }), (ctx, i) => admin.setUserStatus(ctx, i));
def("admin.user.role", "staff.manage", z.object({ user_id: id, role: z.enum(["admin", "operations", "support"]), grant: bool, reason }), (ctx, i) => admin.setUserRole(ctx, i));
def("admin.provider.create", "applications", z.object({ ...providerFields, email, name: s(100), reason }), (ctx, i) => admin.createProvider(ctx, i));
def("admin.provider.invite", "applications", z.object({ user_id: id }), (ctx, i) => admin.resendProviderInvite(ctx, i));
def("admin.document.add", "applications", z.object({ user_id: id, kind: s(40), upload_key: s(200), expires_on: dateo, note: so(500) }), (ctx, i) => admin.staffAddDocument(ctx, i));
def("admin.provider.review", "applications", z.object({ user_id: id, action: reviewAction, reason }), (ctx, i) => admin.reviewProvider(ctx, i));
def("admin.provider.payoutHold", "finance", z.object({ user_id: id, hold: bool, reason }), (ctx, i) => admin.setProviderPayoutHold(ctx, i));
def("admin.provider.category", "applications", z.object({ user_id: id, category_id: id, status: z.enum(["approved", "rejected", "pending"]), expires_on: dateo, note: so(500) }), (ctx, i) => admin.reviewProviderCategory(ctx, i));
def("admin.document.review", "applications", z.object({ id, status: z.enum(["accepted", "rejected"]), note: so(500) }), (ctx, i) => admin.reviewDocument(ctx, i));
def("admin.driver.review", "applications", z.object({ user_id: id, action: reviewAction, reason, checks_expire_on: dateo }), (ctx, i) => admin.reviewDriver(ctx, i));
def("admin.driver.provisionStaff", "staff.manage", z.object({ user_id: id, phone, base_postcode: s(10), reason }), async (ctx, i) => admin.provisionStaffShopper(ctx, { ...i, base_postcode: (await providers.lookupPostcode(ctx, i.base_postcode)).postcode }));
def("admin.category.save", "taxonomy", z.object({ id: ido, parent_id: ido, name: s(80), description: so(500), kind: z.enum(["service", "retail"]), icon: so(30), regulated: bool, required_checks: so(500), active: bool, bookings_enabled: bool }), (ctx, i) => admin.saveCategory(ctx, i));
def("admin.category.move", "taxonomy", z.object({ id, direction: z.enum(["up", "down"]) }), (ctx, i) => admin.moveCategory(ctx, i));
def("admin.category.delete", "taxonomy", z.object({ id }), (ctx, i) => admin.deleteCategory(ctx, i));
def("admin.listing.moderate", "catalogue", z.object({ id, action: z.enum(["suspend", "restore"]), note: reason }), (ctx, i) => admin.moderateListing(ctx, i));
def("admin.review.moderate", "reviews", z.object({ id, action: z.enum(["hide", "publish", "dismiss"]), reason }), (ctx, i) => admin.moderateReview(ctx, i));
def("admin.setting.update", "settings", z.object({ key: s(60), value: z.union([z.string().max(40), z.number(), z.boolean(), z.null()]).default(null), value_gbp: gbpo, unset: bool, reason: so(500) }), (ctx, i) =>
  admin.updateSetting(ctx, { key: i.key, value: i.unset ? null : (i.value_gbp ?? i.value), reason: i.reason, unset: i.unset }));
def("admin.policy.save", "settings", z.object({ slug: z.enum(["terms", "privacy", "cancellations"]), body: s(60000), published: bool }), (ctx, i) => admin.savePolicy(ctx, i));
def("admin.retailer.save", "catalogue", z.object({ id: ido, name: s(80), kind: z.enum(["grocery", "general"]), description: so(500), active: bool }), (ctx, i) => retail.saveRetailer(ctx, i));
const dayHours = z.object({ open: z.string().max(5).optional(), close: z.string().max(5).optional(), closed: bool.optional() }).optional();
def("admin.branch.save", "catalogue", z.object({ id: ido, retailer_id: id, name: s(100), address: s(250), postcode: s(10), hours: z.record(z.string(), dayHours).default({}), hours_source: so(300), published: bool, checkout_enabled: bool }), (ctx, i) =>
  retail.saveBranch(ctx, { ...i, hours: retail.parseHours(i.hours) }));
def("admin.coverage.save", "catalogue", z.object({ outwards: s(1000), note: so(200), remove: bool }), (ctx, i) => retail.saveCoverage(ctx, i));
def("admin.slot.save", "catalogue", z.object({ id: ido, weekdays: z.array(int(0, 6)).max(7).default([]), start: s(5), end: s(5), capacity: int(0, 500), active: bool.optional() }), (ctx, i) => retail.saveSlot(ctx, i));
def("admin.product.save", "catalogue", z.object({
  id: ido, branch_id: id, category_id: ido, name: s(120), brand: so(80), description: so(2000), image_key: so(200), source: so(200), checked_on: dateo, age_restricted: bool, orderable: bool, publish: bool,
  variants: z.array(z.object({ id: ido, label: z.string().trim().max(60).default(""), unit: so(40), cost_gbp: gbp, availability: z.enum(["unknown", "in_stock", "out_of_stock"]).default("unknown"), active: bool })).min(1, "Add at least one variant.").max(40),
}), (ctx, i) => retail.saveProduct(ctx, { ...i, variants: i.variants.map((v) => ({ ...v, cost_pence: v.cost_gbp })) }));
def("admin.product.image.remove", "catalogue", z.object({ id }), (ctx, i) => retail.removeProductImage(ctx, i));
def("admin.product.status", "catalogue", z.object({ id, status: z.enum(["draft", "published", "archived"]) }), (ctx, i) => retail.setProductStatus(ctx, i));
def("admin.product.import", "catalogue", z.object({ branch_id: id, csv: z.string().min(1, "Choose a CSV file.").max(600_000), commit: bool }), (ctx, i) => retail.importProducts(ctx, i));
def("admin.booking.assign", "bookings.manage", z.object({ booking_id: id, listing_id: ido, listing_ids: z.array(id).max(10).default([]), as_quote: bool.default(false), reason }), (ctx, i) =>
  bookings.staffAssign(ctx, { booking_id: i.booking_id, listing_ids: [...i.listing_ids, ...(i.listing_id ? [i.listing_id] : [])], as_quote: i.as_quote, reason: i.reason }));
def("admin.booking.quote", "bookings.manage", z.object({ booking_id: id, listing_id: id, labour_gbp: gbp, materials_gbp: gbpo, note: so(1000), duration_minutes: into(15, 1440), reason, ...availability }), (ctx, i) =>
  bookings.staffRecordQuote(ctx, { ...i, labour_pence: i.labour_gbp, materials_pence: i.materials_gbp ?? 0 }));
def("admin.booking.release", "bookings.manage", z.object({ booking_id: id, listing_id: ido, reason }), (ctx, i) => bookings.staffReleaseProvider(ctx, i));
def("admin.booking.cancel", "bookings.manage", z.object({ booking_id: id, reason }), (ctx, i) => bookings.staffCancelBooking(ctx, i));
def("admin.booking.resolve", "bookings.manage", z.object({ booking_id: id, outcome: z.enum(["resume", "complete", "cancel"]), refund_gbp: gbpo, reason }), (ctx, i) => {
  if (i.refund_gbp && !can(ctx.user, "refunds")) throw new AppError(403, "Only administrators can issue refunds.");
  return bookings.staffResolveDispute(ctx, { booking_id: i.booking_id, outcome: i.outcome, refund_pence: i.refund_gbp, reason: i.reason });
});
def("admin.booking.confirm", "bookings.manage", z.object({ booking_id: id, reason }), (ctx, i) => bookings.staffConfirmCompletion(ctx, i));
def("admin.booking.retryTransfer", "finance", z.object({ booking_id: id }), (ctx, i) => bookings.staffRetryTransfer(ctx, i));
def("admin.refund", "refunds", z.object({ entity_type: z.enum(["booking", "order"]), entity_id: id, amount_gbp: gbp, reason, idem_key: s(80) }), (ctx, i) =>
  i.entity_type === "booking"
    ? bookings.staffRefundBooking(ctx, { booking_id: i.entity_id, amount_pence: i.amount_gbp, reason: i.reason, idem_key: i.idem_key })
    : orders.staffRefundOrder(ctx, { order_id: i.entity_id, amount_pence: i.amount_gbp, reason: i.reason, idem_key: i.idem_key }));
def("admin.order.offer", "orders.manage", z.object({ order_id: id, driver_id: id, reason: so(500) }), (ctx, i) => orders.staffOfferOrder(ctx, i));
def("admin.order.unassign", "orders.manage", z.object({ order_id: id, reason }), (ctx, i) => orders.staffUnassignOrder(ctx, i));
def("admin.order.cancel", "orders.manage", z.object({ order_id: id, reason }), (ctx, i) => orders.staffCancelOrder(ctx, i));
def("admin.driver.settle", "finance", z.object({ earning_id: id, reference: s(120) }), (ctx, i) => admin.recordDriverSettlement(ctx, i));

export const actionNames = () => [...actions.keys()];
export { pageNo };

function authorise(ctx: Ctx, access: Access): void {
  if (access === "public") return;
  const user = requireUser(ctx);
  if (access === "user") return;
  if (access === "provider") {
    if (user.provider !== "approved") throw new AppError(403, "An approved provider account is required.");
  } else if (access === "driver") {
    if (user.driver !== "approved") throw new AppError(403, "An approved shopper/driver account is required.");
  } else if (!can(user, access)) throw new AppError(403, "You don't have permission to do that.");
}

function errorResponse(e: unknown): Response {
  if (e instanceof z.ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of e.issues) fields[String(issue.path[0] ?? "form")] ??= issue.message;
    return Response.json({ ok: false, error: { message: "Please check the highlighted fields.", fields } }, { status: 422 });
  }
  if (e instanceof AppError) return Response.json({ ok: false, error: { message: e.message, fields: e.fields } }, { status: e.status });
  console.error("Unhandled API error", e instanceof Error ? e.stack : e);
  return Response.json({ ok: false, error: { message: "Something went wrong on our side. Please try again." } }, { status: 500 });
}

/** CSRF defence: state-changing requests must come from our own origin (SameSite=Lax cookies are the second layer). */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return origin != null && origin === new URL(request.url).origin;
}

async function runAction(ctx: Ctx, request: Request, name: string): Promise<Response> {
  const action = actions.get(name);
  if (!action) return Response.json({ ok: false, error: { message: "Unknown action." } }, { status: 404 });
  try {
    if (!(request.headers.get("Content-Type") ?? "").includes("application/json")) throw new AppError(415, "Send JSON.");
    if (Number(request.headers.get("Content-Length") ?? 0) > 800_000) throw new AppError(413, "Request too large.");
    authorise(ctx, action.access);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError(400, "Malformed request.");
    }
    const input = action.schema.parse(body ?? {});
    const result = (await action.run(ctx, input as never, request)) as { cookie?: string; data?: unknown } | undefined;
    // Email copies of any transaction alerts this action created go out after the response, never before the write.
    ctx.waitUntil(deliverNotificationEmails(ctx));
    const headers = new Headers({ "Cache-Control": "no-store" });
    if (result && typeof result === "object" && "cookie" in result && typeof result.cookie === "string") {
      headers.set("Set-Cookie", result.cookie);
      return Response.json({ ok: true, data: result.data ?? {} }, { headers });
    }
    return Response.json({ ok: true, data: result ?? {} }, { headers });
  } catch (e) {
    return errorResponse(e);
  }
}

const csv = (body: string, filename: string) =>
  new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" } });

async function sitemap(ctx: Ctx, origin: string): Promise<Response> {
  const [cats, branches] = await Promise.all([
    ctx.db.prepare("SELECT slug FROM categories WHERE kind = 'service' AND active = 1 AND parent_id IS NULL").all<{ slug: string }>(),
    ctx.db.prepare("SELECT b.slug FROM branches b JOIN retailers r ON r.id = b.retailer_id WHERE b.published = 1 AND r.active = 1").all<{ slug: string }>(),
  ]);
  const paths = ["/", "/services", "/shop", "/request", "/become-a-provider", "/drive", "/support", "/about", ...cats.results.map((c) => `/services/${c.slug}`), ...branches.results.map((b) => `/shop/${b.slug}`)];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `  <url><loc>${origin}${p}</loc></url>`).join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

/** Handle non-page routes. Returns null when the request should be rendered by the React application. */
export async function handleApi(request: Request, env: Env, exec?: { waitUntil(p: Promise<unknown>): void }): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/robots.txt") {
    const origin = env.APP_URL || url.origin;
    return new Response(`User-agent: *\nDisallow: /account\nDisallow: /provider\nDisallow: /driver\nDisallow: /admin\nDisallow: /api/\nDisallow: /files/\nDisallow: /basket\nDisallow: /checkout\nDisallow: /book\nDisallow: /setup\nDisallow: /reset\nDisallow: /verify\nSitemap: ${origin}/sitemap.xml\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  // Browsers ask for /favicon.ico whatever the page declares; the real icon is the SVG.
  if (path === "/favicon.ico") return new Response(null, { status: 302, headers: { Location: "/favicon.svg", "Cache-Control": "public, max-age=86400" } });
  const isApi = path.startsWith("/api/");
  if (!isApi && !path.startsWith("/media/") && !path.startsWith("/files/") && path !== "/sitemap.xml") return null;
  try {
    if (path === "/api/stripe/webhook" && request.method === "POST") {
      // Authenticated by Stripe's signature over the raw body, not by cookies or origin.
      const ctx = await auth.makeCtx(new Request(request.url, { headers: {} }), env, exec);
      const res = await payments.handleWebhook(ctx, request);
      ctx.waitUntil(deliverNotificationEmails(ctx));
      return res;
    }
    const ctx = await auth.makeCtx(request, env, exec);
    if (path === "/sitemap.xml") return await sitemap(ctx, env.APP_URL || url.origin);
    if (request.method === "GET" || request.method === "HEAD") {
      if (path.startsWith("/media/")) return await serveFile(ctx, `public/${decodeURIComponent(path.slice(7))}`);
      if (path.startsWith("/files/")) return await serveFile(ctx, `private/${decodeURIComponent(path.slice(7))}`);
      if (path === "/api/export/ledger.csv") {
        if (!can(ctx.user, "finance")) throw new AppError(ctx.user ? 403 : 401, "Not permitted.");
        return csv(await admin.exportLedger(ctx), "soconvenient-ledger.csv");
      }
      const productsExport = /^\/api\/export\/products\/([\w-]+)\.csv$/.exec(path);
      if (productsExport) {
        if (!can(ctx.user, "catalogue")) throw new AppError(ctx.user ? 403 : 401, "Not permitted.");
        return csv(await retail.exportProducts(ctx, productsExport[1]), "products.csv");
      }
      if (path === "/api/location") {
        requireUser(ctx);
        const type = url.searchParams.get("type") === "order" ? "order" : "booking";
        return Response.json({ ok: true, data: await comms.getLocation(ctx, type, url.searchParams.get("id") ?? "") }, { headers: { "Cache-Control": "no-store" } });
      }
      return Response.json({ ok: false, error: { message: "Not found." } }, { status: 404 });
    }
    if (request.method !== "POST") return Response.json({ ok: false, error: { message: "Method not allowed." } }, { status: 405 });
    if (!sameOrigin(request)) return Response.json({ ok: false, error: { message: "Cross-site request blocked." } }, { status: 403 });
    if (path === "/api/upload") return Response.json({ ok: true, data: await handleUpload(ctx, request) });
    return await runAction(ctx, request, path.slice(5));
  } catch (e) {
    if (!isApi && e instanceof AppError) return new Response(e.status === 404 ? "Not found" : e.message, { status: e.status });
    return errorResponse(e);
  }
}

/** Cron housekeeping. Each task is idempotent and independent. */
export async function runScheduled(env: Env): Promise<void> {
  const ctx = await auth.makeCtx(new Request("https://cron.internal/"), env);
  const tasks: [string, () => Promise<unknown>][] = [
    ["bookings", () => bookings.expireStaleBookings(ctx)],
    ["orders", () => orders.expireStaleOrders(ctx)],
    ["uploads", () => purgeOrphanUploads(ctx)],
    ["transfers", () => payments.retryBlockedTransfers(ctx)],
    ["completions", () => bookings.autoConfirmCompletions(ctx)],
    ["emails", () => deliverNotificationEmails(ctx)],
    ["cleanup", async () => {
      await run(ctx.db, "DELETE FROM rate_limits WHERE bucket < ?", ctx.now - 2 * 86_400_000);
      await run(ctx.db, "DELETE FROM sessions WHERE expires_at < ?", ctx.now - 7 * 86_400_000);
      await run(ctx.db, "DELETE FROM auth_tokens WHERE expires_at < ?", ctx.now - 7 * 86_400_000);
    }],
  ];
  for (const [name, task] of tasks) {
    try {
      await task();
    } catch (e) {
      console.error(`scheduled task ${name} failed`, e instanceof Error ? e.message : e);
    }
  }
}

