package com.acme.order;
import java.util.List;
import java.util.function.Function;
public class DefaultOrderService extends BaseService implements OrderService {
  private final PriceCalculator calc = new PriceCalculator();
  @Override
  protected void validate(Order o) { super.validate(o); }
  @Override
  public Receipt process(Order order) {
    return process(order, false);
  }
  @Override
  public Receipt process(Order order, boolean dryRun) {
    validate(order);
    long total = calc.price(order.getQty());
    List.of("a").forEach(calc::audit);
    BaseService.Audit.log("x");
    Function<Order, String> f = o -> calc.format(o.getId());
    Runnable r = new Runnable() {
      @Override public void run() { calc.audit(order.getId()); }
    };
    r.run();
    List.of(order).forEach(o -> calc.audit(f.apply(o)));
    return new Receipt(order.getId(), total);
  }
}
