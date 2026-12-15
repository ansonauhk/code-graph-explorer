package com.acme.order;
public class OrderController {
  private final OrderService service;
  public OrderController(OrderService service) { this.service = service; }
  public Receipt handle(String id) {
    Order o = new Order(id, 3);
    return service.process(o);
  }
}
