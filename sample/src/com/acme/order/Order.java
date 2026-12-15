package com.acme.order;
import lombok.Getter;
@Getter
public class Order {
  private final String id;
  private int qty;
  public Order(String id, int qty) { this.id = id; this.qty = qty; }
}
