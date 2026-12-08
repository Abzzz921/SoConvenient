import { type RouteConfig, index, layout, prefix, route } from "@react-router/dev/routes";

export default [
  // Public site
  index("routes/home.tsx"),
  route("services", "routes/services/index.tsx"),
  route("services/:category", "routes/services/category.tsx"),
  route("listing/:id", "routes/services/listing.tsx"),
  route("pro/:id", "routes/services/provider.tsx"),
  route("book", "routes/book/auto.tsx"),
  route("book/:listingId", "routes/book/manual.tsx"),
  route("shop", "routes/shop/index.tsx"),
  route("shop/:branch", "routes/shop/branch.tsx"),
  route("shop/:branch/:product", "routes/shop/product.tsx"),
  route("basket", "routes/shop/basket.tsx"),
  route("checkout/:branchId", "routes/shop/checkout.tsx"),
  route("search", "routes/search.tsx"),
  route("request", "routes/request.tsx"),
  route("support", "routes/support.tsx"),
  route("become-a-provider", "routes/recruit-provider.tsx"),
  route("drive", "routes/recruit-driver.tsx"),
  route("about", "routes/about.tsx"),
  route("policies/:slug?", "routes/policies.tsx"),

  // Authentication
  route("signin", "routes/auth/signin.tsx"),
  route("register", "routes/auth/register.tsx"),
  route("forgot", "routes/auth/forgot.tsx"),
  route("reset/:token", "routes/auth/reset.tsx"),
  route("verify/:token", "routes/auth/verify.tsx"),
  route("setup/:token", "routes/auth/setup.tsx"),

  // Customer account
  ...prefix("account", [
    layout("routes/account/layout.tsx", [
      index("routes/account/index.tsx"),
      route("bookings", "routes/account/bookings.tsx"),
      route("bookings/:id", "routes/account/booking.tsx"),
      route("orders", "routes/account/orders.tsx"),
      route("orders/:id", "routes/account/order.tsx"),
      route("addresses", "routes/account/addresses.tsx"),
      route("profile", "routes/account/profile.tsx"),
      route("notifications", "routes/account/notifications.tsx"),
      route("requests", "routes/account/requests.tsx"),
      route("requests/:id", "routes/account/request.tsx"),
      route("support", "routes/account/support.tsx"),
      route("support/:id", "routes/account/case.tsx"),
    ]),
  ]),

  // Service provider portal
  ...prefix("provider", [
    layout("routes/provider/layout.tsx", [
      index("routes/provider/index.tsx"),
      route("jobs", "routes/provider/jobs.tsx"),
      route("jobs/:id", "routes/provider/job.tsx"),
      route("listings", "routes/provider/listings.tsx"),
      route("listings/:id", "routes/provider/listing.tsx"),
      route("availability", "routes/provider/availability.tsx"),
      route("earnings", "routes/provider/earnings.tsx"),
      route("reviews", "routes/provider/reviews.tsx"),
      route("profile", "routes/provider/profile.tsx"),
    ]),
  ]),

  // Personal shopper / delivery driver portal
  ...prefix("driver", [
    layout("routes/driver/layout.tsx", [
      index("routes/driver/index.tsx"),
      route("orders/:id", "routes/driver/order.tsx"),
      route("history", "routes/driver/history.tsx"),
      route("profile", "routes/driver/profile.tsx"),
    ]),
  ]),

  // Administration
  ...prefix("admin", [
    layout("routes/admin/layout.tsx", [
      index("routes/admin/index.tsx"),
      route("users", "routes/admin/users.tsx"),
      route("users/:id", "routes/admin/user.tsx"),
      route("applications", "routes/admin/applications.tsx"),
      route("applications/:kind/:id", "routes/admin/application.tsx"),
      route("categories", "routes/admin/categories.tsx"),
      route("listings", "routes/admin/listings.tsx"),
      route("reviews", "routes/admin/reviews.tsx"),
      route("catalogue", "routes/admin/catalogue.tsx"),
      route("catalogue/branch/:id", "routes/admin/branch.tsx"),
      route("catalogue/product/:id", "routes/admin/product.tsx"),
      route("bookings", "routes/admin/bookings.tsx"),
      route("bookings/:id", "routes/admin/booking.tsx"),
      route("orders", "routes/admin/orders.tsx"),
      route("orders/:id", "routes/admin/order.tsx"),
      route("finance", "routes/admin/finance.tsx"),
      route("requests", "routes/admin/requests.tsx"),
      route("requests/:id", "routes/admin/request.tsx"),
      route("support", "routes/admin/support.tsx"),
      route("support/:id", "routes/admin/case.tsx"),
      route("settings", "routes/admin/settings.tsx"),
      route("audit", "routes/admin/audit.tsx"),
    ]),
  ]),
] satisfies RouteConfig;
