import { loyaltyRules } from "../../lib/loyalty/config";
import LoyaltyForm from "./loyalty-form";

export default function CartaPage() {
  return <LoyaltyForm threshold={loyaltyRules().stamps} />;
}
