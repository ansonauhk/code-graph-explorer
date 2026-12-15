package com.acme.order;
public interface OrderService {
  /** Process an order. */
  Receipt process(Order order);
  Receipt process(Order order, boolean dryRun);
}
