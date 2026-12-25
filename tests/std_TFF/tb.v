module tb;
  reg clk, t;
  wire q, q_bar;
  integer errors;

  std_TFF dut (
    .CLK(clk),
    .T(t),
    .Q(q),
    .Q_(q_bar)
  );

  task tick;
    begin
      #1 clk = 1;
      #1 clk = 0;
      #1;
    end
  endtask

  task check(input expected_q, input [127:0] label);
    begin
      if (q !== expected_q || q_bar !== ~expected_q) begin
        errors = errors + 1;
        $display("FAIL %0s: expected Q=%b Q_=%b, got Q=%b Q_=%b", label, expected_q, ~expected_q, q, q_bar);
      end
    end
  endtask

  initial begin
    errors = 0;
    clk = 0;
    t = 0;
    #1;
    check(1'b0, "initial");

    // Hold 0 when T=0
    tick();
    check(1'b0, "hold 0");
    tick();
    check(1'b0, "hold 0 again");

    // Toggle 0 -> 1 when T=1
    t = 1;
    tick();
    check(1'b1, "toggle 0->1");

    // Hold 1 when T=0
    t = 0;
    tick();
    check(1'b1, "hold 1");
    tick();
    check(1'b1, "hold 1 again");

    // Toggle 1 -> 0 -> 1 -> 0 when T=1
    t = 1;
    tick();
    check(1'b0, "toggle 1->0");
    tick();
    check(1'b1, "toggle 0->1 (2)");
    tick();
    check(1'b0, "toggle 1->0 (2)");

    // Changing T while CLK=0 does not alter Q
    t = 1;
    #1 t = 0;
    check(1'b0, "no edge change");

    if (errors == 0) $display("PASS: std_TFF");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
