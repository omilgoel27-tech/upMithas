# Launch checklist

## A. Business details needed from the owner (never invented)

Enter these in **admin.html, Settings**. The dashboard lists any that are missing.

- [ ] Legal business name, registered address, GSTIN, FSSAI licence number
- [ ] Customer support email, phone and hours
- [ ] HSN code and GST rate for each product (confirm with your CA), and whether retail prices include GST
- [ ] Final product list: names, descriptions, ingredients exactly as on the label, sizes, packed weights, prices, MRP, photos
- [ ] Opening stock for every size, and low-stock alert levels
- [ ] Wholesale price guidance and standard quotation terms
- [ ] Delivery fee, free-delivery threshold, COD on/off, COD fee and limits
- [ ] Bank account details for wholesale transfers (account name, number, IFSC, bank, branch, UPI)
- [ ] Pickup address/PIN code and standard package size for shipping
- [ ] Admin email for alerts
- [ ] Privacy policy, terms and conditions, shipping policy, cancellation & refund policy (your text or your lawyer's)
- [ ] Real contact details on the wholesale page (it currently shows a placeholder phone number)

## B. Approvals needed (cost)

- [ ] Hosting (app server + PostgreSQL), domain and DNS
- [ ] Transactional email service
- [ ] Shiprocket plan and wallet
- [ ] Razorpay live activation (after test-mode sign-off)

## C. Verification before launch

- [ ] Razorpay **test mode** in a real browser: pay, fail, dismiss and retry, refund; webhook delivery confirmed
- [ ] COD order placed, shipped and delivered with the mock courier
- [ ] Wholesale: enquiry, quotation, acceptance, bank transfer verified, and Razorpay payment for a quotation
- [ ] Shiprocket field names verified with test credentials; one real test shipment created and cancelled
- [ ] Sign-up, email confirmation, password reset and Google sign-in with real email delivery
- [ ] Every page checked on mobile and desktop (Chrome, Safari)
- [ ] Tailwind built locally and the content-security policy enforced with no console errors
- [ ] Mock-up images replaced
- [ ] Backup taken and a restore tested
- [ ] `/readyz` uptime monitor and log retention in place
- [ ] Security review of the final branch
